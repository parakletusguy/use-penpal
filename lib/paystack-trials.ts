import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { writer } from "@/lib/supabase";
import { billingProviderKey } from "./billing-delivery.ts";
import { paymentReference, type TestSettings } from "./paystack.ts";
import type { Trial } from "./paystack-subscription.ts";

// Detect a stale tab without putting merchant or account identifiers in the page.
// The signed-in owner, price and subscription state are always rechecked on POST.
export function checkoutOffer(s: TestSettings, previous?: string) {
  return createHash("sha256").update(JSON.stringify([
    s.merchant, s.owner, s.checkoutId, s.plan, s.amount, previous ?? null,
  ])).digest("hex");
}

const row = z.object({
  id: z.uuid(), currency: z.literal("NGN"), amount_minor: z.number().int().positive(),
  external_key: z.string().regex(/^PLN_[A-Za-z0-9]{1,60}\.pp-[a-f0-9]{32}$/),
});

function savedTrial(value: unknown): Trial & { id: string } {
  const { id, amount_minor: amount, external_key } = row.parse(value);
  const [plan, reference] = external_key.split(".");
  return { id, plan, reference, amount };
}

// Resolve historical prices even after checkout moves to a different plan. A reference
// must identify exactly one binding within this sandbox merchant. No user-supplied id.
export async function boundTrial(settings: TestSettings, reference: string) {
  if (!paymentReference.test(reference)) return null;
  const { data, error } = await writer().from("research_billing_subscriptions")
    .select("id,external_key,currency,amount_minor").eq("provider", billingProviderKey(settings))
    .like("external_key", "%." + reference).limit(2);
  if (error || !data || data.length !== 1) throw new Error("Test payment binding unavailable.");
  const trial = savedTrial(data[0]);
  return trial.reference === reference ? trial : null;
}

export async function fullyRefunded(settings: TestSettings, binding: string, id: number, amount: number) {
  const { data, error } = await writer().from("research_billing_events")
    .select("id,research_billing_subscriptions!inner(external_key)")
    .eq("provider", billingProviderKey(settings)).eq("research_billing_subscriptions.external_key", binding)
    .eq("kind", "refund").eq("payment_key", String(id)).eq("amount_minor", amount)
    .lte("occurred_at", "now").limit(1);
  if (error || !data) throw new Error("Test refund history unavailable.");
  return data.length === 1;
}

// The paid subscription remains manageable even while a later checkout is pending.
export async function pendingCheckout(settings: TestSettings, owner: string, paidId?: string) {
  if (settings.owner !== owner) throw new Error("Test subscription unavailable.");
  const { data, error } = await writer().from("research_billing_subscriptions")
    .select("id").eq("provider", billingProviderKey(settings)).eq("owner_id", owner)
    .order("created_at", { ascending: false }).order("id").limit(1);
  if (error || !data) throw new Error("Test checkout status unavailable.");
  return data[0]?.id !== paidId;
}

export async function latestPaidTrial(settings: TestSettings, owner: string) {
  if (settings.owner !== owner) return null;
  const { data, error } = await writer().from("research_billing_subscriptions")
    .select("id,external_key,currency,amount_minor,research_billing_events!inner(kind)")
    .eq("provider", billingProviderKey(settings)).eq("owner_id", owner)
    .eq("research_billing_events.kind", "paid")
    .order("created_at", { ascending: false }).order("id").limit(1);
  if (error || !data) throw new Error("Test payment history unavailable.");
  return data.length === 0 ? null : savedTrial(data[0]);
}
