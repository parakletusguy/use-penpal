import { z } from "zod";
import { customerAddress, merchantId, paymentReference, testPlan,
  type PaystackRequest, type TestSettings } from "./paystack.ts";

// The caller resolves this immutable checkout from the signed-in owner's ledger binding.
// A former plan can still renew after checkout for a different plan has been configured.
export type Trial = { reference: string; plan: string; amount: number };
const boundTrial = z.object({
  reference: z.string().regex(paymentReference),
  plan: z.string().regex(/^PLN_[a-zA-Z0-9]{1,60}$/),
  amount: z.int().positive().max(2_147_483_647),
});
const identity = z.object({
  domain: z.literal("test"), integration: merchantId, id: z.int().positive(), email: z.string(),
});
const customerReply = z.object({ status: z.literal(true), data: identity });
const code = z.string().regex(/^SUB_[a-zA-Z0-9]{1,60}$/);
const listReply = z.object({
  status: z.literal(true),
  data: z.tuple([z.object({ subscription_code: code })]),
  meta: z.object({ total: z.literal(1), page: z.literal(1).optional(), pageCount: z.literal(1).optional(),
    skipped: z.literal(0).optional() }),
});
const detailReply = z.object({ status: z.literal(true), data: z.object({
  domain: z.literal("test"), integration: merchantId, subscription_code: code,
  customer: identity, plan: testPlan, amount: z.int().positive(), quantity: z.literal(1).optional(),
  status: z.string(), email_token: z.unknown(),
}) });
const token = z.string().regex(/^\S{1,512}$/);

type Inactive = "ended" | "non-renewing" | "unknown";

async function checkTrial<T extends "active" | "requested" | "unknown">(
  s: TestSettings, trial: Trial, api: PaystackRequest,
  onRenewing: (subscriptionCode: string, emailToken: unknown) => Promise<T>,
): Promise<T | Inactive> {
  if (s.mode !== "sandbox" || s.provider !== "paystack" || !s.secret.startsWith("sk_test_") ||
      !boundTrial.safeParse(trial).success) return "unknown";
  try {
    const address = customerAddress(trial.reference);
    const account = customerReply.parse(await api("/customer/" + encodeURIComponent(address))).data;
    if (account.email !== address || account.integration !== s.merchant) return "unknown";

    // A separate synthetic customer per checkout allows exactly one subscription.
    // Never choose between several codes, even when just one appears active.
    const result = listReply.parse(await api("/subscription?customer=" + account.id + "&perPage=2"));
    const subscriptionCode = result.data[0].subscription_code;
    const found = detailReply.parse(await api("/subscription/" + subscriptionCode)).data;
    if (found.subscription_code !== subscriptionCode || found.integration !== s.merchant ||
        found.customer.id !== account.id || found.customer.email !== address ||
        found.customer.integration !== s.merchant || found.plan.integration !== s.merchant ||
        found.plan.plan_code !== trial.plan || found.plan.amount !== trial.amount || found.amount !== trial.amount) {
      return "unknown";
    }
    switch (found.status) {
      case "non-renewing": return "non-renewing";
      case "cancelled": case "complete": case "completed": return "ended";
      // A subscription in attention can still debit on the next payment date.
      case "active": case "attention": return await onRenewing(subscriptionCode, found.email_token);
      default: return "unknown";
    }
  } catch {
    // No provider response, credential or payment data should reach a route error.
    return "unknown";
  }
}

export async function inspectTrial(s: TestSettings, trial: Trial, api: PaystackRequest): Promise<"active" | Inactive> {
  return checkTrial(s, trial, api, async () => "active" as const);
}

export async function stopRenewal(s: TestSettings, trial: Trial, api: PaystackRequest): Promise<"requested" | Inactive> {
  return checkTrial(s, trial, api, async (subscriptionCode, emailToken) => {
    const body = { code: subscriptionCode, token: token.parse(emailToken) };
    const response = await api("/subscription/disable", body);
    // A signed notification or a later fresh read must confirm the change.
    return z.object({ status: z.literal(true) }).safeParse(response).success ? "requested" as const : "unknown" as const;
  });
}
