import { createHash } from "node:crypto";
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

export type BillingScope = Readonly<{
  provider: string;
  merchant: string;
  mode: "sandbox" | "live";
}>;

// Use this key for both subscription binding and event delivery. The ledger scopes
// subscription, payment and event IDs by its 40-character provider column. Never
// fall back to a legacy provider name whose merchant and environment are unknown.
export function billingProviderKey({ provider, merchant, mode }: BillingScope) {
  if (!providerName.safeParse(provider).success || !key.safeParse(merchant).success ||
      !["sandbox", "live"].includes(mode)) throw new Error("Billing configuration is incomplete.");
  const identity = JSON.stringify([provider, merchant, mode]);
  return "b1-" + createHash("sha256").update(identity).digest("hex").slice(0, 36);
}

// Construct this adapter on the server. Verify the original bytes with the approved
// provider's SDK, including delivery freshness, before normalizing a single event.
// Return null for an unverifiable delivery. Throw for transient provider failures.
export type BillingAdapter = BillingScope & {
  verify: (raw: Uint8Array, headers: Headers) => Promise<{
    merchant: string; mode: BillingScope["mode"]; event: unknown;
  } | { merchant: string; mode: BillingScope["mode"]; ignored: true } | null>;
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
  const { provider, merchant, mode } = adapter;
  const providerKey = billingProviderKey({ provider, merchant, mode });
  if (!raw.byteLength) return "invalid";
  const verified = await adapter.verify(raw, headers);
  if (!verified || verified.merchant !== merchant || verified.mode !== mode) return "unverified";
  if ("ignored" in verified) return "ignored";
  const parsed = eventSchema.safeParse(verified.event);
  if (!parsed.success) return "invalid";
  const event = parsed.data;
  if (event.kind === "paid" && Date.parse(event.periodStart) >= Date.parse(event.periodEnd)) return "invalid";
  const result = await record(ledgerArgs(providerKey, event));
  const outcome = outcomes.safeParse(result);
  if (!outcome.success) throw new Error("Payment delivery could not be confirmed.");
  return outcome.data;
}
