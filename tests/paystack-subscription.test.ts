import assert from "node:assert/strict";
import test from "node:test";
import { inspectTrial, stopRenewal, type Trial } from "../lib/paystack-subscription.ts";
import { testSettings, type PaystackRequest } from "../lib/paystack.ts";

const s = testSettings({
  APP_URL: "http://localhost:3012", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  PENPAL_PAYSTACK_TEST_OWNER_ID: "b7d3d4e5-24c6-4232-a28b-b4a0657f02fa",
  PENPAL_PAYSTACK_TEST_PLAN: "PLN_new", PENPAL_PAYSTACK_TEST_AMOUNT_KOBO: "50000",
  PENPAL_PAYSTACK_TEST_INTEGRATION_ID: "931", PENPAL_PAYSTACK_TEST_SECRET: "sk_test_" + "x".repeat(36),
  PENPAL_PAYSTACK_TEST_WEBHOOK_SECRET: "whsec_" + "y".repeat(36),
})!;
const trial: Trial = { reference: "pp-" + "b".repeat(32), plan: "PLN_old", amount: 20000 };
const account = { id: 123, email: trial.reference + "@example.test", integration: 931, domain: "test" };
const plan = { domain: "test", integration: 931, plan_code: trial.plan, amount: trial.amount,
  interval: "monthly", currency: "NGN" };
const subscription = { subscription_code: "SUB_trial", status: "active", integration: 931,
  domain: "test", customer: account, amount: trial.amount, plan, quantity: 1, email_token: "mock-only" };
const reply = (data: unknown) => ({ status: true, data });
const list = { ...reply([{ subscription_code: "SUB_trial" }]),
  meta: { total: 1, skipped: 0, pageCount: 1, page: 1, perPage: 2 } };
const reads = ["/customer/" + trial.reference + "%40example.test", "/subscription?customer=123&perPage=2",
  "/subscription/SUB_trial"];

function fixture(...responses: unknown[]) {
  const calls: string[] = [];
  const writes: object[] = [];
  const api: PaystackRequest = async (path, body) => {
    calls.push(path);
    if (body) writes.push(body);
    const value = responses.shift();
    if (value instanceof Error) throw value;
    return value;
  };
  return { calls, writes, api };
}

test("only stop the former plan for its original synthetic customer while new checkout is paused", async () => {
  assert.equal(s.canStart, false);
  for (const status of ["active", "attention"]) {
    const steps = [reply(account), list, reply({ ...subscription, status })];
    const view = fixture(...steps);
    assert.equal(await inspectTrial(s, trial, view.api), "active");
    assert.deepEqual(view.calls, reads);
    assert.deepEqual(view.writes, []);
    const stop = fixture(...steps, { status: true });
    assert.equal(await stopRenewal(s, trial, stop.api), "requested");
    assert.deepEqual(stop.calls, [...reads, "/subscription/disable"]);
    assert.deepEqual(stop.writes, [{ code: "SUB_trial", token: "mock-only" }]);
  }
});

test("non-renewing and ended subscriptions need no further request or token", async () => {
  for (const status of ["non-renewing", "cancelled", "complete", "completed", "unknown"]) {
    const expected = ["cancelled", "complete", "completed"].includes(status) ? "ended" : status;
    for (const action of [inspectTrial, stopRenewal]) {
      const provider = fixture(reply(account), list, reply({ ...subscription, status, email_token: null }));
      assert.equal(await action(s, trial, provider.api), expected);
      assert.deepEqual(provider.calls, reads);
      assert.deepEqual(provider.writes, []);
    }
  }
});

test("only canonical synthetic references can start the lookup and every customer check must match", async () => {
  const empty = fixture();
  for (const change of [{ reference: "other@example.test" }, { reference: "../example" },
    { reference: trial.reference.toUpperCase() }, { plan: "other" }, { amount: 1.5 }, { amount: -1 }]) {
    assert.equal(await stopRenewal(s, { ...trial, ...change }, empty.api), "unknown");
  }
  assert.equal(await stopRenewal({ ...s, secret: "sk_live_fake" }, trial, empty.api), "unknown");
  assert.deepEqual(empty.calls, []);
  for (const change of [{ email: "other@example.test" }, { integration: 999 }, { domain: "live" },
    { id: 0 }, { id: 2 ** 53 }]) {
    const provider = fixture(reply({ ...account, ...change }));
    assert.equal(await stopRenewal(s, trial, provider.api), "unknown");
    assert.deepEqual(provider.calls, reads.slice(0, 1));
    assert.deepEqual(provider.writes, []);
  }
});

test("reject ambiguous listings, malformed codes and partially retrieved subscriptions without fallback", async () => {
  for (const response of [
    { ...list, status: false }, { ...list, data: [] }, { ...list, data: [subscription, subscription] },
    { ...list, data: [{ subscription_code: "SUB_trial/redirect" }] },
    { ...list, meta: undefined }, { ...list, meta: { ...list.meta, total: 2 } },
    { ...list, meta: { ...list.meta, skipped: 1 } }, { ...list, meta: { ...list.meta, pageCount: 2 } },
  ]) {
    const provider = fixture(reply(account), response, reply(subscription), { status: true });
    assert.equal(await stopRenewal(s, trial, provider.api), "unknown");
    assert.deepEqual(provider.calls, reads.slice(0, 2));
    assert.deepEqual(provider.writes, []);
  }
});

test("verify the authoritative subscription and restrict token use to its own disable request", async () => {
  for (const change of [
    { subscription_code: "SUB_other" }, { domain: "live" }, { integration: 22 }, { quantity: 2 },
    { amount: s.amount }, { email_token: "" }, { email_token: null }, { email_token: " " },
    ...[{ id: 124 }, { email: "other@example.test" }, { domain: "live" }, { integration: 22 }]
      .map(fields => ({ customer: { ...account, ...fields } })),
    ...[{ domain: "live" }, { integration: 22 }, { interval: "weekly" }, { currency: "USD" },
      { plan_code: s.plan }, { amount: s.amount }].map(fields => ({ plan: { ...plan, ...fields } })),
  ]) {
    const provider = fixture(reply(account), list, reply({ ...subscription, ...change }), { status: true });
    assert.equal(await stopRenewal(s, trial, provider.api), "unknown");
    assert.deepEqual(provider.calls, reads);
    assert.deepEqual(provider.writes, []);
  }
});

test("provider failures never imply cancellation and never cause an automatic repeated POST", async () => {
  const failure = new Error("private fixture data");
  for (const bad of [failure, { status: false }, { status: "true" }, null]) {
    const steps = [reply(account), list, reply(subscription), { status: true }];
    for (let i = 0; i < steps.length; i++) {
      const provider = fixture(...steps.slice(0, i), bad, ...steps.slice(i + 1));
      assert.equal(await stopRenewal(s, trial, provider.api), "unknown");
      assert.equal(provider.calls.length, i + 1);
      assert.equal(provider.writes.length, i === 3 ? 1 : 0);
    }
  }
});
