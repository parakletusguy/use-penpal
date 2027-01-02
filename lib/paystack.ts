import { z } from "zod";
import { billingProviderKey } from "./billing-delivery.ts";

// Only the initial NGN 1,000 monthly test rate has been approved for the benchmark.
const initialAmountKobo = 100_000;
const loopback = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/;

// This adapter is deliberately restricted to the isolated trial and loopback.
const settings = z.object({
  APP_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  PENPAL_PAYSTACK_TEST_SECRET: z.string().regex(/^sk_test_[a-zA-Z0-9_-]{20,}$/),
  PENPAL_PAYSTACK_TEST_WEBHOOK_SECRET: z.string().regex(/^whsec_[^\s,]{20,}$/),
  PENPAL_PAYSTACK_TEST_INTEGRATION_ID: z.string().regex(/^[1-9]\d{0,14}$/),
  PENPAL_PAYSTACK_TEST_OWNER_ID: z.uuid(),
  PENPAL_PAYSTACK_TEST_PLAN: z.string().regex(/^PLN_[a-zA-Z0-9]{1,60}$/),
  PENPAL_PAYSTACK_TEST_AMOUNT_KOBO: z.string().regex(/^[1-9]\d{0,9}$/)
    .transform(Number).pipe(z.number().int().max(2147483647)),
});

export function testSettings(env: Record<string, string | undefined>) {
  const result = settings.safeParse(env);
  if (!result.success) return null;
  const s = result.data;
  const url = new URL(s.APP_URL);
  if (s.APP_URL !== url.origin && s.APP_URL !== url.origin + "/") return null;
  const local = loopback.test(url.origin) && loopback.test(s.NEXT_PUBLIC_SUPABASE_URL);
  const hosted = /^https:\/\/penpal-academic-benchmark(?:-[a-z0-9-]+)?\.vercel\.app$/;
  if (!local &&
      !(hosted.test(url.origin) && s.NEXT_PUBLIC_SUPABASE_URL === "https://rftwytllryzfxpjihhmh.supabase.co")) return null;
  const attempt = z.uuidv4().safeParse(env.PENPAL_PAYSTACK_TEST_CHECKOUT);
  return {
    provider: "paystack", mode: "sandbox" as const, merchant: s.PENPAL_PAYSTACK_TEST_INTEGRATION_ID,
    owner: s.PENPAL_PAYSTACK_TEST_OWNER_ID, origin: url.origin,
    plan: s.PENPAL_PAYSTACK_TEST_PLAN, amount: s.PENPAL_PAYSTACK_TEST_AMOUNT_KOBO,
    secret: s.PENPAL_PAYSTACK_TEST_SECRET, signingSecret: s.PENPAL_PAYSTACK_TEST_WEBHOOK_SECRET,
    checkoutId: attempt.success ? attempt.data.toLowerCase() : null,
    // Keep historical subscriptions readable when checkout is paused.
    canStart: attempt.success && env.PENPAL_PILOT_ENABLED !== "1" &&
      (local || s.PENPAL_PAYSTACK_TEST_AMOUNT_KOBO === initialAmountKobo),
  };
}

export type TestSettings = NonNullable<ReturnType<typeof testSettings>>;

// The server supplies the last paid trial from the signed-in owner's ledger.
// Only matched loopback app and database fixtures may simulate a plan change.
export function approvedCheckout(s: TestSettings, previous: { plan: string } | null) {
  return s.canStart && (previous ? loopback.test(s.origin) && previous.plan !== s.plan : s.amount === initialAmountKobo);
}

// Next normalizes 127.0.0.1 to localhost in request.url. Keep the original Host and port exact.
export function matchesReceiver(request: Request, origin: string) {
  const expected = new URL(origin);
  const actual = new URL(request.url);
  if (request.headers.get("host") !== expected.host) return false;
  if (expected.hostname === "127.0.0.1" && actual.hostname === "localhost") actual.hostname = "127.0.0.1";
  return actual.origin === origin;
}

export const paymentReference = /^pp-[a-f0-9]{32}$/;
export const customerAddress = (ref: string) => ref + "@example.test";
export const bindingKey = (s: TestSettings, ref: string) => s.plan + "." + ref;
export const merchantId = z.number().int().positive().transform(String);
export const testPlan = z.object({
  domain: z.literal("test"), integration: merchantId, plan_code: z.string(),
  interval: z.literal("monthly"), currency: z.literal("NGN"), amount: z.number().int().positive(),
});
export function matchesPlan(s: TestSettings, plan: z.infer<typeof testPlan>) {
  return plan.integration === s.merchant && plan.plan_code === s.plan && plan.amount === s.amount;
}

export type PaystackRequest = (path: string, body?: object) => Promise<unknown>;

export function paystackApi(s: TestSettings, send = fetch): PaystackRequest {
  // One cache per delivery. Refund and charge verification can need the same transaction.
  const reads = new Map<string, Promise<unknown>>();
  async function request(path: string, body?: object) {
    if (!s.secret.startsWith("sk_test_") || !/^\/[a-z]/.test(path)) throw new Error("Invalid test configuration.");
    const response = await send("https://api.paystack.co" + path, {
      method: body ? "POST" : "GET", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: "Bearer " + s.secret, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error("Paystack test service unavailable.");
    const result: unknown = await response.json();
    if (!z.object({ status: z.literal(true) }).safeParse(result).success) {
      throw new Error("The test request was not confirmed.");
    }
    return result;
  }
  return (path, body) => {
    if (body) return request(path, body);
    if (!reads.has(path)) reads.set(path, request(path));
    return reads.get(path)!;
  };
}

const initialized = z.object({ status: z.literal(true), data: z.object({
  reference: z.string(), authorization_url: z.string().regex(/^https:\/\/checkout\.paystack\.com\/[a-zA-Z0-9_-]+$/),
}) });
type Binding = { provider: string; owner_id: string; external_key: string; currency: string; amount_minor: number };

export async function startCheckout(s: TestSettings, owner: string, api: PaystackRequest,
  bind: (row: Binding) => Promise<void>, previous: { plan: string } | null = null) {
  if (!approvedCheckout(s, previous) || !s.checkoutId || owner !== s.owner) return null;
  // Paystack overrides amount with the plan price. Check the actual test plan before initialization.
  const plan = z.object({ status: z.literal(true), data: testPlan }).safeParse(await api("/plan/" + s.plan));
  if (!plan.success || !matchesPlan(s, plan.data.data)) return null;
  // All tabs in this trial use one unique provider reference and one unique ledger binding.
  const reference = "pp-" + s.checkoutId.replaceAll("-", "");
  const checkout = initialized.safeParse(await api("/transaction/initialize", {
    email: customerAddress(reference), reference, currency: "NGN", amount: String(s.amount),
    plan: s.plan, channels: ["card"], callback_url: s.origin + "/app/settings/billing",
  }));
  if (!checkout.success || checkout.data.data.reference !== reference) return null;
  // Never release the redirect until the owner and expected price are durably bound.
  await bind({ provider: billingProviderKey(s), owner_id: owner, external_key: bindingKey(s, reference),
    currency: "NGN", amount_minor: s.amount });
  return checkout.data.data.authorization_url;
}
