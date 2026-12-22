import { z } from "zod";
import type { BillingAdapter } from "./billing-delivery.ts";
import { bindingKey, customerAddress, matchesPlan, merchantId, paymentReference, testPlan,
  type PaystackRequest, type TestSettings } from "./paystack.ts";
import type { Trial } from "./paystack-subscription.ts";
import { confirmedRefund } from "./paystack-refund.ts";
import { verifyPaystackSignature } from "./paystack-signature.ts";

const time = z.iso.datetime({ offset: true });
const id = z.number().int().positive();
const reference = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.=-]{0,119}$/);
const customer = z.object({ email: z.string().regex(/^pp-[a-f0-9]{32}@example\.test$/) });
const code = z.string().regex(/^SUB_[a-zA-Z0-9]{1,60}$/);
const txn = z.object({ domain: z.literal("test"), integration: merchantId.optional(),
  status: z.enum(["success", "reversed"]), id, reference, currency: z.literal("NGN"),
  amount: id, customer, paid_at: time, plan: z.union([z.string(), z.object({ plan_code: z.string() })]).nullish() });
const subscription = z.object({ domain: z.literal("test"), integration: merchantId, plan: testPlan, amount: id,
  customer, subscription_code: code, status: z.string(), updatedAt: time, next_payment_date: time.nullish() });
const invoice = z.object({ domain: z.literal("test"), subscription: z.object({ subscription_code: code }),
  customer, amount: id, invoice_code: z.string().regex(/^INV_[a-zA-Z0-9]{1,60}$/), period_start: time,
  period_end: time, paid: z.boolean(), transaction: z.object({ reference, currency: z.literal("NGN"),
    status: z.string(), amount: id }).nullish() });

type Lookup = {
  find: (reference: string) => Promise<Trial | null>;
  fullyRefunded: (binding: string, id: number, amount: number) => Promise<boolean>;
};

// Reversed can also mean a dispute. Only add a historical receipt when an already
// effective, verified full refund guarantees that this payment cannot grant access.
async function recordable(t: { status: string; binding: string; id: number; amount: number }, lookup?: Lookup) {
  if (t.status === "success") return true;
  if (!lookup) return false;
  if (!await lookup.fullyRefunded(t.binding, t.id, t.amount)) throw new Error("Awaiting payment reconciliation.");
  return true;
}

async function originalSettings(s: TestSettings, email: string, lookup?: Lookup) {
  if (!lookup) return s;
  const reference = email.split("@")[0];
  const trial = await lookup.find(reference);
  if (!trial || trial.reference !== reference) return null;
  return { ...s, plan: trial.plan, amount: trial.amount };
}

async function transaction(api: PaystackRequest, s: TestSettings, ref: string, lookup?: Lookup) {
  const response = z.object({ status: z.literal(true), data: txn }).safeParse(await api("/transaction/verify/" + encodeURIComponent(ref)));
  if (!response.success) return null;
  const t = response.data.data;
  const plan = typeof t.plan === "string" ? t.plan : t.plan?.plan_code;
  if (t.reference !== ref || (t.integration && t.integration !== s.merchant)) return null;
  const original = await originalSettings(s, t.customer.email, lookup);
  if (!original || t.amount !== original.amount || (plan && plan !== original.plan)) return null;
  return { ...t, binding: bindingKey(original, t.customer.email.split("@")[0]) };
}

// Paystack bills monthly sign-ups on days 29–31 on the following 28th.
function firstPeriodEnd(start: string) {
  const date = new Date(start);
  date.setUTCMonth(date.getUTCMonth() + 1, Math.min(28, date.getUTCDate()));
  return date.toISOString();
}

const ignored = Symbol("ignored");

async function normalize(event: string, data: unknown, s: TestSettings, api: PaystackRequest, lookup?: Lookup) {
  if (event === "charge.success") {
    const charge = z.object({ domain: z.literal("test"), integration: merchantId.optional(), id, reference,
      status: z.literal("success"), amount: id, currency: z.literal("NGN") }).safeParse(data);
    if (!charge.success || (charge.data.integration && charge.data.integration !== s.merchant)) return null;
    const c = charge.data;
    // Recurring charges arrive separately in invoice.update with authoritative period boundaries.
    if (!paymentReference.test(c.reference)) return ignored;
    const t = await transaction(api, s, c.reference, lookup);
    if (!t || t.id !== c.id || t.amount !== c.amount || t.customer.email !== customerAddress(c.reference) ||
        !await recordable(t, lookup)) return null;
    return { kind: "paid", eventKey: "charge." + t.id, subscriptionKey: t.binding,
      paymentKey: String(t.id), amountMinor: t.amount, currency: t.currency, occurredAt: t.paid_at,
      periodStart: t.paid_at, periodEnd: firstPeriodEnd(t.paid_at) };
  }
  if (event === "refund.processed") {
    const refund = await confirmedRefund(data, s.merchant, api);
    if (!refund || !reference.safeParse(refund.reference).success) return null;
    const t = await transaction(api, s, refund.reference, lookup);
    if (!t || t.id !== refund.transactionId || refund.currency !== t.currency || refund.amountMinor > t.amount) return null;
    return { kind: "refund", eventKey: "refund." + t.id + "." + refund.amountMinor,
      subscriptionKey: t.binding, paymentKey: String(t.id),
      amountMinor: refund.amountMinor, currency: t.currency, occurredAt: refund.occurredAt };
  }

  const isInvoice = event === "invoice.update" || event === "invoice.payment_failed";
  if (!isInvoice && event !== "subscription.not_renew" && event !== "subscription.disable") return ignored;
  const bill = isInvoice ? invoice.safeParse(data).data : undefined;
  const control = !isInvoice ? z.object({ subscription_code: code, domain: z.literal("test") }).safeParse(data).data : undefined;
  const subCode = bill?.subscription.subscription_code ?? control?.subscription_code;
  if (!subCode) return null;
  const response = z.object({ status: z.literal(true), data: subscription }).safeParse(await api("/subscription/" + subCode));
  if (!response.success) return null;
  const sub = response.data.data;
  if (sub.subscription_code !== subCode || sub.integration !== s.merchant) return null;
  const terms = await originalSettings(s, sub.customer.email, lookup);
  if (!terms || !matchesPlan(terms, sub.plan) || sub.amount !== terms.amount) return null;
  const subscriptionKey = bindingKey(terms, sub.customer.email.split("@")[0]);
  if (!bill) {
    // Only a current cancellation confirmed by the provider can change the account.
    if (!["non-renewing", "cancelled", "complete", "completed"].includes(sub.status)) return null;
    const cancelAt = sub.status === "non-renewing" ? sub.next_payment_date : sub.updatedAt;
    if (!cancelAt) return null;
    return { kind: "cancel", subscriptionKey, occurredAt: sub.updatedAt, cancelAt,
      eventKey: "cancel." + subCode + "." + sub.updatedAt };
  }
  if (bill.amount !== terms.amount || bill.customer.email !== sub.customer.email) return null;
  const duration = Date.parse(bill.period_end) - Date.parse(bill.period_start);
  if (duration <= 0 || duration > 32 * 86400000) return null;
  if (event === "invoice.payment_failed") {
    if (bill.paid || bill.transaction?.status === "success") return null;
    return { kind: "failed", subscriptionKey, occurredAt: bill.period_start, eventKey: "failed." + bill.invoice_code };
  }
  if (!bill.paid) return ignored;
  if (bill.transaction?.status !== "success" || bill.transaction.amount !== terms.amount) return null;
  if (paymentReference.test(bill.transaction.reference)) return ignored;
  const t = await transaction(api, terms, bill.transaction.reference);
  if (!t || t.customer.email !== sub.customer.email || !await recordable(t, lookup)) return null;
  return { kind: "paid", subscriptionKey, eventKey: "charge." + t.id, paymentKey: String(t.id),
    occurredAt: t.paid_at, periodStart: bill.period_start, periodEnd: bill.period_end,
    amountMinor: t.amount, currency: t.currency };
}

export function paystackAdapter(s: TestSettings, api: PaystackRequest, lookup?: Lookup): BillingAdapter {
  const { provider, mode, merchant } = s;
  return { provider, mode, merchant, async verify(raw, headers) {
    if (!verifyPaystackSignature(raw, headers, s.signingSecret)) return null;
    let input: unknown;
    try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); }
    catch { return null; }
    const parsed = z.object({ event: z.string().min(1), data: z.record(z.string(), z.unknown()) }).safeParse(input);
    if (!parsed.success) return null;
    const result = await normalize(parsed.data.event, parsed.data.data, s, api, lookup);
    if (result === ignored) return { merchant, mode, ignored: true as const };
    return result && { merchant, mode, event: result };
  } };
}
