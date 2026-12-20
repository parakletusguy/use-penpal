import { z } from "zod";

const providerName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const key = z.string().min(1).max(160).refine(value => value.trim() === value && !/[\p{Cc}]/u.test(value));
const time = z.iso.datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const base = { eventKey: key, subscriptionKey: key, occurredAt: time };
const payment = { paymentKey: key, currency: z.string().regex(/^[A-Z]{3}$/),
  amountMinor: z.number().int().positive().max(2147483647) };
const eventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, ...payment, kind: z.literal("paid"), periodStart: time, periodEnd: time }),
  // Refund amounts must be the provider's cumulative total for this payment.
  z.strictObject({ ...base, ...payment, kind: z.literal("refund") }),
  z.strictObject({ ...base, kind: z.literal("cancel"), cancelAt: time }),
  z.strictObject({ ...base, kind: z.enum(["resume", "failed"]) }),
]);
const outcomes = z.enum(["recorded", "duplicate", "unbound", "invalid", "conflict"]);

// Construct this adapter on the server. Verify the original bytes with the approved
// provider's SDK, including delivery freshness, before normalizing a single event.
// Return null for an unverifiable delivery. Throw for transient provider failures.
export type BillingAdapter = {
  provider: string;
  merchant: string;
  mode: "sandbox" | "live";
  verify: (raw: Uint8Array, headers: Headers) => Promise<{
    merchant: string; mode: "sandbox" | "live"; event: unknown;
  } | null>;
};

function ledgerArgs(provider: string, event: z.infer<typeof eventSchema>) {
  const charge = event.kind === "paid" || event.kind === "refund" ? event : null;
  return {
    p_provider: provider, p_subscription_key: event.subscriptionKey, p_event_key: event.eventKey,
    p_kind: event.kind, p_occurred_at: event.occurredAt,
    p_payment_key: charge?.paymentKey ?? null, p_currency: charge?.currency ?? null,
    p_amount_minor: charge?.amountMinor ?? null,
    p_period_start: event.kind === "paid" ? event.periodStart : null,
    p_period_end: event.kind === "paid" ? event.periodEnd : null,
    p_cancel_at: event.kind === "cancel" ? event.cancelAt : null,
  };
}

export async function ingestBillingDelivery(raw: Uint8Array, headers: Headers, adapter: BillingAdapter,
  record: (args: ReturnType<typeof ledgerArgs>) => Promise<unknown>) {
  if (!providerName.safeParse(adapter.provider).success || !key.safeParse(adapter.merchant).success ||
      !["sandbox", "live"].includes(adapter.mode)) throw new Error("Billing configuration is incomplete.");
  if (!raw.byteLength) return "invalid";
  const verified = await adapter.verify(raw, headers);
  if (!verified || verified.merchant !== adapter.merchant || verified.mode !== adapter.mode) return "unverified";
  const parsed = eventSchema.safeParse(verified.event);
  if (!parsed.success) return "invalid";
  const event = parsed.data;
  if (event.kind === "paid" && Date.parse(event.periodStart) >= Date.parse(event.periodEnd)) return "invalid";
  const result = await record(ledgerArgs(adapter.provider, event));
  const outcome = outcomes.safeParse(result);
  if (!outcome.success) throw new Error("Payment delivery could not be confirmed.");
  return outcome.data;
}
