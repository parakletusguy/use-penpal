import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { billingProviderKey, ingestBillingDelivery } from "../lib/billing-delivery.ts";
import { approvedCheckout, bindingKey, paystackApi, startCheckout, testSettings, type PaystackRequest } from "../lib/paystack.ts";
import { paystackAdapter } from "../lib/paystack-events.ts";

const env = {
  APP_URL: "http://localhost:3012", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  PENPAL_PAYSTACK_TEST_OWNER_ID: "b7d3d4e5-24c6-4232-a28b-b4a0657f02fa",
  PENPAL_PAYSTACK_TEST_CHECKOUT: "746bc61d-3e97-4464-a838-1ad67221622a", PENPAL_PAYSTACK_TEST_PLAN: "PLN_mock",
  PENPAL_PAYSTACK_TEST_INTEGRATION_ID: "931", PENPAL_PAYSTACK_TEST_AMOUNT_KOBO: "100000",
  PENPAL_PAYSTACK_TEST_SECRET: "sk_test_" + "x".repeat(36),
  PENPAL_PAYSTACK_TEST_WEBHOOK_SECRET: "whsec_" + "y".repeat(36),
};
const s = testSettings(env)!;
const plan = { integration: 931, domain: "test", plan_code: s.plan, interval: "monthly", amount: s.amount, currency: "NGN" };
const response = (data: unknown) => ({ status: true, data });
const reference = "pp-" + "f".repeat(32);
const customer = { email: reference + "@example.test" };
const charge = { id: 63, reference, amount: s.amount, currency: "NGN", domain: "test",
  status: "success", paid_at: "2026-01-31T12:00:00Z", customer };
const subscription = { domain: "test", integration: 931, plan, amount: s.amount, customer, subscription_code: "SUB_trial",
  status: "active", updatedAt: "2026-02-28T12:00:00Z", next_payment_date: "2026-03-28T12:00:00Z" };
const invoice = { domain: "test", amount: s.amount, invoice_code: "INV_mock", customer, subscription, paid: true,
  transaction: { reference: "tx-2", status: "success", amount: s.amount, currency: "NGN" },
  period_start: "2026-02-28T12:00:00Z", period_end: "2026-03-28T12:00:00Z" };
const renewal = { ...charge, reference: "tx-2", id: 64, paid_at: "2026-02-28T12:00:08Z" };

test("only an isolated test account can start a configured monthly checkout", async () => {
  assert.equal(testSettings({ ...env, PENPAL_PAYSTACK_TEST_SECRET: "sk_live_" + "x".repeat(36) }), null);
  assert.equal(testSettings({ ...env, APP_URL: "https://use-penpal.vercel.app" }), null);
  assert.equal(testSettings({ ...env, NEXT_PUBLIC_SUPABASE_URL: "https://another.supabase.co" }), null);
  assert.equal(testSettings({ ...env, PENPAL_PAYSTACK_TEST_WEBHOOK_SECRET: "" }), null);
  assert.equal(testSettings({ ...env, PENPAL_PAYSTACK_TEST_AMOUNT_KOBO: "1.50" }), null);
  assert.equal(testSettings({ ...env, PENPAL_PILOT_ENABLED: "1" })?.canStart, false);
  assert.equal(testSettings({ ...env, PENPAL_PAYSTACK_TEST_CHECKOUT: "" })?.canStart, false);
  assert.equal(await startCheckout(s, "other", async () => assert.fail(), async () => assert.fail()), null);
  for (const change of [{ integration: 27 }, { domain: "live" }, { amount: 20 }, { currency: "USD" },
    { interval: "weekly" }, { plan_code: "PLN_another" }]) {
    assert.equal(await startCheckout(s, s.owner, async p => {
      assert.equal(p, "/plan/PLN_mock");
      return response({ ...plan, ...change });
    }, async () => assert.fail()), null);
  }
  for (const url of ["https://elsewhere.example.test", "https://checkout.paystack.com@other.example.test/abcdef",
    "https://checkout.paystack.com/test?next=other", "https://checkout.paystack.com/right"]) {
    let bound = false;
    let ref = "";
    const result = await startCheckout(s, s.owner, async (path, body) => {
      if (path.startsWith("/plan/")) return response(plan);
      assert.equal(path, "/transaction/initialize");
      ref = (body as { reference: string }).reference;
      assert.equal(ref, "pp-746bc61d3e974464a8381ad67221622a");
      assert.deepEqual(body, { email: ref + "@example.test", reference: ref, channels: ["card"], currency: "NGN",
        amount: "100000", plan: "PLN_mock", callback_url: s.origin + "/app/settings/billing" });
      return response({ reference: ref, authorization_url: url });
    }, async row => {
      assert.deepEqual(row, { provider: billingProviderKey(s), owner_id: s.owner, external_key: bindingKey(s, ref),
        currency: "NGN", amount_minor: 100000 });
      bound = true;
    });
    assert.equal(bound, url.endsWith("/right"));
    assert.equal(result, bound ? url : null);
  }
});

test("benchmark checkout accepts only the approved initial rate and keeps subscription management separate", async () => {
  const benchmark = { ...env, APP_URL: "https://penpal-academic-benchmark-fixture.vercel.app",
    NEXT_PUBLIC_SUPABASE_URL: "https://rftwytllryzfxpjihhmh.supabase.co" };
  const first = testSettings(benchmark)!;
  const previous = { plan: "PLN_earlier" };
  const never = async () => assert.fail("A paused checkout may not contact Paystack or bind a subscription");
  assert.equal(approvedCheckout(first, null), true);
  assert.equal(await startCheckout(first, first.owner, never, never, previous), null);
  assert.equal(testSettings({ ...benchmark, APP_URL: env.APP_URL }), null);
  assert.equal(testSettings({ ...env, APP_URL: benchmark.APP_URL }), null);
  for (const amount of ["99999", "100001", "120000"]) {
    const mispriced = testSettings({ ...benchmark, PENPAL_PAYSTACK_TEST_AMOUNT_KOBO: amount });
    assert.ok(mispriced, "Refunds and cancellation still need the test settings");
    assert.equal(mispriced.canStart, false);
    assert.equal(await startCheckout(mispriced, first.owner, never, never), null);
    assert.equal(await startCheckout(mispriced, first.owner, never, never, previous), null);
    const fixture = testSettings({ ...env, PENPAL_PAYSTACK_TEST_AMOUNT_KOBO: amount })!;
    assert.equal(await startCheckout(fixture, fixture.owner, never, never), null);
    assert.equal(approvedCheckout(fixture, { plan: fixture.plan }), false);
    assert.equal(approvedCheckout(fixture, previous), true);
  }
});

test("Paystack HTTP requests pin the destination, prohibit redirects and only reuse reads within a delivery", async () => {
  let count = 0;
  const api = paystackApi(s, async (url, init) => {
    count++;
    assert.equal(url, "https://api.paystack.co/plan/PLN_mock");
    assert.equal(init?.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + s.secret);
    return Response.json(response(plan));
  });
  await api("/plan/PLN_mock");
  await api("/plan/PLN_mock");
  assert.equal(count, 1);
  await assert.rejects(api("//example.test"));
  await assert.rejects(paystackApi(s, async () => Response.json({ status: false }))("/plan/PLN_mock"));
});

type Args = Parameters<Parameters<typeof ingestBillingDelivery>[3]>[0];
async function deliver(name: string, data: object, api: PaystackRequest, record: (args: Args) => Promise<string>,
  signedAt = Math.floor(Date.now() / 1000)) {
  const raw = Buffer.from(JSON.stringify({ event: name, data }));
  const mac = createHmac("sha512", s.signingSecret).update(signedAt + ".").update(raw).digest("hex");
  const headers = new Headers({ "Paystack-Signature": "t=" + signedAt + ",v1=whk_mock:" + mac });
  return ingestBillingDelivery(raw, headers, paystackAdapter(s, api), record);
}

test("signed charges, invoices, cancellations and refunds reconcile to the same bound test subscription", async () => {
  const log: Args[] = [];
  const record = async (row: Args) => {
    assert.equal(row.p_subscription_key, bindingKey(s, reference));
    assert.equal(row.p_provider, billingProviderKey(s));
    if (log.some(x => x.p_event_key === row.p_event_key)) return "duplicate";
    log.push(row);
    return "recorded";
  };
  const api: PaystackRequest = async path => {
    if (path === "/transaction/verify/" + reference) return response(charge);
    if (path === "/transaction/verify/tx-2") return response(renewal);
    if (path === "/subscription/SUB_trial") return response(subscription);
    if (path.startsWith("/refund?transaction=64&")) return response([5000, 95000].map((amount, i) => ({
      domain: "test", status: "processed", integration: 931, currency: "NGN", amount,
      transaction: 64, id: 91 + i, refunded_at: "2026-03-05T03:00:00Z" })));
    return assert.fail();
  };
  assert.equal(await deliver("charge.success", charge, api, record), "recorded");
  assert.equal(await deliver("charge.success", charge, api, record), "duplicate");
  assert.equal(log[0].p_period_end, "2026-02-28T12:00:00.000Z");
  assert.equal(await deliver("charge.success", renewal, api, record), "ignored");
  assert.equal(await deliver("invoice.payment_failed", { ...invoice, transaction: null, paid: false }, api, record), "recorded");
  assert.equal(await deliver("invoice.update", invoice, api, record), "recorded");
  assert.equal(log[2].p_period_end, invoice.period_end);
  assert.equal(log[2].p_payment_key, "64");
  assert.equal(await deliver("subscription.not_renew", subscription,
    async () => response({ ...subscription, status: "non-renewing" }), record), "recorded");
  assert.equal(log[3].p_cancel_at, subscription.next_payment_date);
  const refund = { integration: 931, domain: "test", transaction_reference: "tx-2", amount: "95000",
    currency: "NGN", status: "processed" };
  assert.equal(await deliver("refund.processed", refund, api, record), "recorded");
  assert.equal(await deliver("refund.processed", { ...refund, amount: "5000" }, api, record), "duplicate");
  assert.equal(log[4].p_amount_minor, 100000);
  assert.equal(log[4].p_payment_key, "64");
  assert.deepEqual(log.map(x => x.p_kind), ["paid", "failed", "paid", "cancel", "refund"]);
});

test("unconfirmed or mismatched payments never call the ledger", async () => {
  const never = async () => assert.fail();
  assert.equal(await deliver("charge.success", charge, never, never, 1), "unverified");
  for (const change of [{ customer: { email: "someone@example.test" } }, { amount: 1 }, { domain: "live" },
    { id: 64 }, { currency: "USD" }, { integration: 1234 }, { status: "reversed" }, { plan: "PLN_unrelated" }]) {
    assert.equal(await deliver("charge.success", charge, async () => response({ ...charge, ...change }), never), "unverified");
  }
  assert.equal(await deliver("subscription.disable", subscription, async () => response(subscription), never), "unverified");
  assert.equal(await deliver("invoice.update", { ...invoice, period_end: "2031-01-01T00:00:00Z" },
    async () => response(subscription), never), "unverified");
  await assert.rejects(deliver("charge.success", charge, async () => { throw new Error("offline"); }, never), /offline/);
});
