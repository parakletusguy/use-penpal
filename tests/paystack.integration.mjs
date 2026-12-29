import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { startEmailCodeSite } from "./support/email-code-site.mjs";

const amount = 100000, merchant = 34567, plan = "PLN_fixture";
const secret = "sk_test_" + randomUUID(), signing = "whsec_" + randomUUID();
const owner = "owner@example.test", other = "other@example.test";
const checkout = "https://checkout.paystack.com/offline-test";
const provider = "b1-" + createHash("sha256")
  .update(JSON.stringify(["paystack", String(merchant), "sandbox"])).digest("hex").slice(0, 36);
const paidAt = "2026-01-31T09:00:00.000Z";

function account(email) {
  const user = { id: randomUUID(), email, aud: "authenticated", role: "authenticated", is_anonymous: false,
    app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = encode({ alg: "HS256", typ: "JWT" }) + "." +
    encode({ sub: user.id, email, aud: user.aud, role: user.role, is_anonymous: false, exp: expires });
  const signature = createHmac("sha256", "local-fixture").update(token).digest("base64url");
  return { access_token: token + "." + signature, refresh_token: "fixture-refresh",
    expires_in: 3600, expires_at: expires, token_type: "bearer", user };
}

test("test checkout binds a synthetic owner before redirect and accepts only signed, verified events",
  { timeout: 45_000 }, async t => {
    const accounts = [account(owner), account(other)];
    const ownerId = accounts[0].user.id;
    const calls = [], subscriptions = [], deliveries = [], ledger = new Set(), reads = [], errors = [];
    let enrollment = null, billing = null, failInsert = false, badInitialize = false, initialize, charge;
    const trialId = randomUUID(), replacementId = randomUUID(), secondPlan = "PLN_replacement", secondAmount = amount + 1000;
    const token = "test-cancellation-" + randomUUID();
    let lifecycle = "active", stopped = 0;
    let databaseReady = true;
    const database = createServer(async (req, res) => {
      const { pathname } = new URL(req.url, "http://127.0.0.1");
      const reply = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (req.method === "GET" && pathname === "/auth/v1/user") {
        const session = accounts.find(a => "Bearer " + a.access_token === req.headers.authorization);
        return session ? reply(200, session.user) : reply(401, {});
      }
      if (req.method === "GET" && pathname === "/rest/v1/research_billing_events") {
        const q = new URL(req.url, "http://127.0.0.1").searchParams;
        if (req.headers.authorization !== "Bearer fixture-writer" || q.get("provider") !== "eq." + provider ||
            q.get("kind") !== "eq.refund" || q.get("occurred_at") !== "lte.now" ||
            !q.get("select").includes("research_billing_subscriptions!inner")) return reply(403, {});
        const exists = deliveries.some(d => d.p_kind === "refund" &&
          q.get("research_billing_subscriptions.external_key") === "eq." + d.p_subscription_key &&
          q.get("payment_key") === "eq." + d.p_payment_key && q.get("amount_minor") === "eq." + d.p_amount_minor);
        return reply(200, exists ? [{ id: randomUUID() }] : []);
      }
      if (req.method === "GET" && pathname === "/rest/v1/research_billing_subscriptions") {
        const q = new URL(req.url, "http://127.0.0.1").searchParams;
        if (req.headers.authorization !== "Bearer fixture-writer" || q.get("provider") !== "eq." + provider) {
          return reply(403, {});
        }
        const match = q.get("external_key");
        if (match) {
          const rows = subscriptions.filter(s => match === "like.%." + s.external_key.split(".")[1]);
          return reply(200, rows.map(s => ({ ...s, id: trialId })));
        }
        if (q.get("select") === "id" && q.get("owner_id") === "eq." + ownerId) {
          return reply(200, subscriptions.length ? [{ id: subscriptions.length === 1 ? trialId : replacementId }] : []);
        }
        if (q.get("owner_id") !== "eq." + ownerId || q.get("research_billing_events.kind") !== "eq.paid" ||
            !q.get("select").includes("research_billing_events!inner")) return reply(403, {});
        return reply(200, deliveries.length ? [{ ...subscriptions[0], id: trialId }] : []);
      }
      if (req.method === "POST") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const input = JSON.parse(body || "{}");
        if (pathname === "/auth/v1/verify") {
          const session = accounts.find(a => a.user.email === input.email);
          return session && input.type === "email" && input.token === "012345" ? reply(200, session) : reply(403, {});
        }
        if (req.headers.authorization !== "Bearer fixture-writer") return reply(403, {});
        if (pathname === "/rest/v1/rpc/read_research_pilot" || pathname === "/rest/v1/rpc/read_research_billing") {
          reads.push([pathname.split("/").at(-1), input.p_owner_id]);
          return reply(200, pathname.endsWith("pilot") ? enrollment : billing);
        }
        if (pathname === "/rest/v1/rpc/read_research_provider_readiness") {
          return databaseReady ? reply(200, { etta: false, checkout: true }) : reply(404, {});
        }
        if (pathname === "/rest/v1/rpc/read_research_billing_receipt") {
          const item = billing?.payments.find(p => p.id === input.p_receipt_id);
          return reply(200, input.p_owner_id === ownerId && item ? item : null);
        }
        if (pathname === "/rest/v1/rpc/bind_research_test_checkout") {
          calls.push("insert");
          if (failInsert) return reply(503, { code: "08006", message: "Simulated insert failure" });
          if (input.p_previous_id !== (subscriptions.length ? trialId : null) ||
              subscriptions.some(s => s.provider === input.p_provider && s.external_key === input.p_external_key)) {
            return reply(200, false);
          }
          subscriptions.push({ owner_id: input.p_owner_id, provider: input.p_provider, external_key: input.p_external_key,
            currency: "NGN", amount_minor: input.p_amount_minor });
          return reply(200, true);
        }
        if (pathname === "/rest/v1/rpc/record_research_billing_event") {
          deliveries.push(input);
          if (!subscriptions.some(s => s.provider === input.p_provider && s.external_key === input.p_subscription_key)) {
            return reply(200, "unbound");
          }
          const key = JSON.stringify([input.p_provider, input.p_event_key]);
          if (ledger.has(key)) return reply(200, "duplicate");
          ledger.add(key);
          return reply(200, "recorded");
        }
      }
      errors.push("Unexpected database route " + pathname);
      return reply(404, {});
    });

    Object.assign(process.env, {
      NEXT_TELEMETRY_DISABLED: "1", SUPABASE_SECRET_KEY: "fixture-writer", PENPAL_PILOT_ENABLED: "0",
      PENPAL_PAYSTACK_TEST_OWNER_ID: ownerId, PENPAL_PAYSTACK_TEST_CHECKOUT: "0",
      PENPAL_PAYSTACK_TEST_AMOUNT_KOBO: String(amount), PENPAL_PAYSTACK_TEST_PLAN: plan,
      PENPAL_PAYSTACK_TEST_INTEGRATION_ID: String(merchant), PENPAL_PAYSTACK_TEST_SECRET: secret,
      PENPAL_PAYSTACK_TEST_WEBHOOK_SECRET: signing,
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, options) => {
      const url = new URL(input.url ?? input);
      if (url.hostname === "127.0.0.1" && url.protocol === "http:") return originalFetch(input, options);
      if (url.origin === "https://api.paystack.co") {
        const req = new Request(input, options);
        if (req.headers.get("authorization") !== "Bearer " + secret) throw new Error("Wrong fixture key");
        const ok = data => Response.json({ status: true, data });
        const addr = charge && charge.reference + "@example.test";
        const customer = { id: 123, email: addr, domain: "test", integration: merchant };
        if (addr && url.pathname === "/customer/" + encodeURIComponent(addr)) return ok(customer);
        if (url.pathname + url.search === "/subscription?customer=123&perPage=2") {
          return Response.json({ status: true, data: [{ subscription_code: "SUB_trial" }], meta: { total: 1, page: 1, pageCount: 1 } });
        }
        if (url.pathname === "/subscription/SUB_trial") return ok({
          domain: "test", integration: merchant, subscription_code: "SUB_trial", status: lifecycle, email_token: token,
          customer, amount, plan: { domain: "test", integration: merchant, plan_code: plan, interval: "monthly", amount, currency: "NGN" },
        });
        if (url.pathname === "/subscription/disable") {
          const input = await req.json();
          if (req.method !== "POST" || input.token !== token || input.code !== "SUB_trial") throw new Error("Wrong subscription");
          stopped++;
          return Response.json({ status: true });
        }
        if (req.method === "GET" && url.pathname === "/plan/" + secondPlan) {
          calls.push("replacement");
          return ok({ domain: "test", integration: merchant, currency: "NGN", plan_code: secondPlan,
            interval: "monthly", amount: secondAmount });
        }
        if (req.method === "GET" && url.pathname === "/plan/" + plan) {
          calls.push("plan");
          return ok({ domain: "test", integration: merchant, currency: "NGN", plan_code: plan, interval: "monthly", amount });
        }
        if (req.method === "POST" && url.pathname === "/transaction/initialize") {
          calls.push("initialize");
          initialize = await req.json();
          return ok({ reference: badInitialize ? "wrong" : initialize.reference, authorization_url: checkout });
        }
        if (charge && req.method === "GET" && url.pathname === "/refund" && url.searchParams.get("transaction") === String(charge.id)) {
          return ok([{ id: 77, transaction: charge.id, domain: "test", integration: merchant, currency: "NGN",
            amount, status: "processed", refunded_at: "2026-04-01T00:00:00Z" }]);
        }
        if (charge && req.method === "GET" && url.pathname === "/transaction/verify/" + charge.reference) {
          calls.push("verify");
          return ok({ ...charge, plan, paid_at: paidAt, customer: { email: addr } });
        }
      }
      errors.push("Blocked unexpected network request");
      throw new Error(errors.at(-1));
    };
    t.after(() => { globalThis.fetch = originalFetch; });
    const site = await startEmailCodeSite(t, database);
    const origin = process.env.APP_URL;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    async function signIn(email) {
      const client = site.newClient();
      const code = await client.submit(await client.request("/login"), { email, intent: "use-code" });
      const result = await client.submit(code, { email, intent: "verify", code: "012345" });
      assert.equal(result.status, 303);
      assert.equal(result.location, "/app");
      return client;
    }
    const approved = await signIn(owner), outsider = await signIn(other);
    let offer;
    function renderedOffer(page) {
      const value = page.html.match(/<input\b(?=[^>]*name="offer")[^>]*value="([0-9a-f]{64})"/)?.[1];
      assert.ok(value);
      return "offer=" + value;
    }
    async function attempt(status, client = approved, headers = { origin }, body = offer) {
      const response = await client.request("/api/account/billing/checkout",
        headers.origin === origin ? body : undefined, "POST", { "content-type": "application/x-www-form-urlencoded", ...headers });
      assert.equal(response.status, status);
      assert.equal(response.location, status === 303 ? checkout : null);
      assert.match(response.headers.get("cache-control"), /no-store/);
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      const output = response.html + JSON.stringify([...response.headers]);
      for (const value of [secret, signing, owner, other, ownerId, "fixture-writer", "Simulated insert failure"]) {
        assert.equal(output.includes(value), false, "The checkout response must not disclose private values");
      }
    }
    async function billingPage(client, showCheckout) {
      const page = await client.request("/app/settings/billing");
      assert.equal(page.status, 200);
      assert.equal(page.html.includes("Open test checkout"), showCheckout);
      if (showCheckout) offer = renderedOffer(page);
      for (const privateValue of [secret, signing, "fixture-writer"]) {
        assert.equal(page.html.includes(privateValue), false);
      }
      reads.length = 0;
    }
    await billingPage(approved, false);
    await attempt(404);
    process.env.PENPAL_PAYSTACK_TEST_CHECKOUT = randomUUID();
    // Even a matching plan and rate from the provider cannot become an unapproved first offer.
    process.env.PENPAL_PAYSTACK_TEST_PLAN = secondPlan;
    process.env.PENPAL_PAYSTACK_TEST_AMOUNT_KOBO = String(secondAmount);
    await billingPage(approved, false);
    await attempt(404, approved, { origin }, "offer=unapproved");
    assert.deepEqual(calls, []);
    assert.deepEqual(subscriptions, []);
    process.env.PENPAL_PAYSTACK_TEST_PLAN = plan;
    process.env.PENPAL_PAYSTACK_TEST_AMOUNT_KOBO = String(amount);
    await billingPage(approved, true);
    await billingPage(outsider, false);
    await attempt(403, approved, { origin: "https://different.example.test" });
    await attempt(403, approved, { origin, "sec-fetch-site": "cross-site" });
    await attempt(401, site);
    await attempt(404, outsider);
    assert.deepEqual(reads, []);
    enrollment = { status: "participating", cohort: "trca-january" };
    await billingPage(approved, false);
    await attempt(403);
    assert.deepEqual(reads.splice(0), [["read_research_pilot", ownerId]]);
    assert.deepEqual(calls, []);
    enrollment = null;
    billing = { accessUntil: "2030-01-01T00:00:00Z", cancellationAt: null, payments: [], renewalFailed: false };
    await billingPage(approved, false);
    await attempt(409);
    assert.deepEqual(calls, []);
    reads.length = 0;
    billing = null;
    // A stale offer cannot start a provider transaction while a migration is missing.
    databaseReady = false;
    await billingPage(approved, false);
    await attempt(503);
    assert.deepEqual(calls, []);
    assert.deepEqual(subscriptions, []);
    assert.deepEqual(reads.splice(0), [["read_research_pilot", ownerId], ["read_research_billing", ownerId]]);
    databaseReady = true;
    badInitialize = true;
    await attempt(503);
    assert.deepEqual(calls.splice(0), ["plan", "initialize"]);
    badInitialize = false;
    failInsert = true;
    await attempt(503);
    assert.deepEqual(calls.splice(0), ["plan", "initialize", "insert"]);
    assert.deepEqual(subscriptions, []);
    failInsert = false;
    // No second redirect can be released while the first signed delivery is outstanding.
    await attempt(303);
    await attempt(409);
    assert.deepEqual(calls.splice(0), ["plan", "initialize", "insert"]);
    const checks = [["read_research_pilot", ownerId], ["read_research_billing", ownerId]];
    assert.deepEqual(reads, [...checks, ...checks, ...checks, ...checks]);
    const ref = initialize.reference;
    assert.match(ref, /^pp-[a-f0-9]{32}$/);
    assert.deepEqual(initialize, {
      reference: ref, email: ref + "@example.test", currency: "NGN", amount: String(amount),
      plan, channels: ["card"], callback_url: origin + "/app/settings/billing",
    });
    const subscription = plan + "." + ref;
    assert.deepEqual(subscriptions, [{ provider, owner_id: ownerId, external_key: subscription,
      amount_minor: amount, currency: "NGN" }]);

    process.env.PENPAL_PAYSTACK_TEST_CHECKOUT = randomUUID();
    const pending = await approved.request("/app/settings/billing");
    assert.match(pending.html, /test checkout is awaiting confirmation/);
    assert.doesNotMatch(pending.html, /Open test checkout|switch test plan/);
    await attempt(409);
    assert.deepEqual(calls, []);
    assert.equal(subscriptions.length, 1);
    // Keep the provider-facing route independent from a browser session and the checkout switch.
    process.env.PENPAL_PAYSTACK_TEST_CHECKOUT = "0";
    const paused = await approved.request("/app/settings/billing");
    assert.match(paused.html, /test checkout is awaiting confirmation/);
    assert.match(paused.html, /Refresh billing status/);
    assert.match(paused.html, /report a pending test checkout/);
    assert.doesNotMatch(paused.html, /continue there|Open test checkout|switch test plan|no billing history/);
    assert.doesNotMatch((await outsider.request("/app/settings/billing")).html, /test checkout is awaiting confirmation/);
    await attempt(404);
    process.env.PENPAL_PAYSTACK_TEST_CHECKOUT = randomUUID();
    enrollment = { status: "participating", cohort: "trca-january" };
    const free = await approved.request("/app/settings/billing");
    assert.match(free.html, /Test checkout is paused/);
    assert.doesNotMatch(free.html, /continue there|Open test checkout|switch test plan/);
    await attempt(403);
    assert.deepEqual(calls, []);
    assert.equal(subscriptions.length, 1);
    enrollment = null;
    process.env.PENPAL_PAYSTACK_TEST_CHECKOUT = "0";
    charge = { domain: "test", integration: merchant, amount, reference: ref, id: 54321, currency: "NGN", status: "success" };
    const raw = Buffer.from(JSON.stringify({ event: "charge.success", data: charge }, null, 2) + "\n");
    async function deliver(body, status, signed = raw) {
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac("sha512", signing).update(timestamp + ".").update(signed).digest("hex");
      const result = await fetch(origin + "/api/billing/paystack", {
        method: "POST", body, redirect: "manual", headers: {
          "Content-Type": "application/json",
          "Paystack-Signature": "t=" + timestamp + ",v1=whk_fixture:" + signature,
        },
      });
      assert.equal(result.status, status);
      assert.equal(await result.text(), "");
      assert.match(result.headers.get("cache-control"), /no-store/);
    }
    await deliver(raw.subarray(0, -1), 401);
    assert.deepEqual(calls, []);
    assert.deepEqual(deliveries, []);
    for (const count of [1, 2]) {
      await deliver(raw, 200);
      assert.deepEqual(calls.splice(0), ["verify"]);
      assert.equal(deliveries.length, count);
      assert.equal(ledger.size, 1);
      assert.deepEqual(deliveries.at(-1), {
        p_provider: provider, p_subscription_key: subscription, p_event_key: "charge." + charge.id,
        p_kind: "paid", p_payment_key: String(charge.id), p_amount_minor: amount, p_currency: "NGN",
        p_occurred_at: paidAt, p_period_start: paidAt, p_period_end: "2026-02-28T09:00:00.000Z", p_cancel_at: null,
      });
    }
    // No caller can cancel a different trial or choose a Paystack token or customer.
    const renewal = "/api/account/billing/renewal";
    const form = (body, client = approved, extra = {}) => client.request(renewal, body, "POST", {
      "content-type": "application/x-www-form-urlencoded", ...extra,
    });
    const confirmation = "trial=" + trialId + "&confirm=stop";
    const current = await approved.request("/app/settings/billing");
    assert.match(current.html, /Stop test renewal/);
    assert.equal(current.html.includes(token), false);
    enrollment = { status: "participating", cohort: "trca-january" };
    const invited = await approved.request("/app/settings/billing");
    assert.match(invited.html, /Stop test renewal/);
    assert.doesNotMatch(invited.html, /Open test checkout|switch test plan/);
    enrollment = null;
    assert.doesNotMatch((await outsider.request("/app/settings/billing")).html, /Stop test renewal/);
    assert.equal((await form(confirmation, outsider)).status, 404);
    assert.equal((await form(confirmation, approved, { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await form("trial=" + trialId)).status, 400);
    assert.equal((await form(confirmation + "&token=spoof")).status, 400);
    assert.equal((await form("trial=" + randomUUID() + "&confirm=stop")).status, 409);
    assert.equal(stopped, 0);
    const stopping = await form(confirmation);
    assert.equal(stopping.status, 303);
    assert.equal(stopping.location, origin + "/app/settings/billing?renewal=check");
    assert.equal(stopping.html.includes(token), false);
    assert.equal(stopped, 1);
    assert.equal(ledger.size, 1, "a browser request cannot write a ledger cancellation");

    // The old provider subscription must end before changing the test rate.
    process.env.PENPAL_PAYSTACK_TEST_PLAN = secondPlan;
    process.env.PENPAL_PAYSTACK_TEST_AMOUNT_KOBO = String(secondAmount);
    process.env.PENPAL_PAYSTACK_TEST_CHECKOUT = randomUUID();
    await attempt(409);
    const next = await approved.request("/app/settings/billing");
    assert.match(next.html, /Check eligibility and switch test plan/);
    const replacement = renderedOffer(next);
    assert.notEqual(offer, replacement);
    await attempt(409, approved, { origin }, replacement);
    lifecycle = "non-renewing";
    offer = replacement;
    await attempt(409);
    assert.equal((await form(confirmation)).status, 303);
    assert.equal(stopped, 1);
    assert.deepEqual(calls, []);
    lifecycle = "cancelled";
    process.env.PENPAL_PAYSTACK_TEST_AMOUNT_KOBO = String(secondAmount + 1);
    await attempt(409);
    assert.deepEqual(calls, []);
    process.env.PENPAL_PAYSTACK_TEST_AMOUNT_KOBO = String(secondAmount);
    await attempt(303);
    assert.deepEqual(calls.splice(0), ["replacement", "initialize", "insert"]);
    assert.notEqual(initialize.reference, ref);
    assert.equal(initialize.plan, secondPlan);
    assert.equal(subscriptions[1].amount_minor, secondAmount);
    assert.equal(subscriptions[1].external_key, secondPlan + "." + initialize.reference);
    await deliver(raw, 200);
    assert.equal(deliveries.at(-1).p_subscription_key, subscription);
    assert.equal(deliveries.at(-1).p_amount_minor, amount);
    assert.equal(ledger.size, 1);
    charge.status = "reversed";
    await deliver(raw, 503);
    assert.equal(ledger.size, 1);
    const refunded = Buffer.from(JSON.stringify({ event: "refund.processed", data: {
      integration: merchant, domain: "test", status: "processed", transaction_reference: ref,
      amount: String(amount), currency: "NGN",
    } }));
    await deliver(refunded, 200, refunded);
    assert.equal(deliveries.at(-1).p_kind, "refund");
    assert.equal(deliveries.at(-1).p_subscription_key, subscription);
    assert.equal(deliveries.at(-1).p_amount_minor, amount);
    assert.equal(ledger.size, 2);
    await deliver(raw, 200);
    assert.equal(deliveries.at(-1).p_kind, "paid");
    assert.equal(ledger.size, 2, "recovering the historical receipt must not create a second charge");
    // The label must survive removal of the entire checkout configuration.
    delete process.env.PENPAL_PAYSTACK_TEST_SECRET;
    const payment = { id: randomUUID(), isTest: true, paidAt, periodStart: paidAt,
      periodEnd: "2026-02-28T09:00:00.000Z", amountMinor: amount, currency: "NGN", refundedMinor: 0 };
    billing = { accessUntil: null, cancellationAt: null, renewalFailed: false, payments: [payment] };
    const page = await approved.request("/app/settings/billing");
    assert.match(page.html, /Simulated payment. No money moved/);
    assert.doesNotMatch(page.html, /Open test checkout/);
    const path = "/api/account/billing/receipts/" + payment.id;
    const receipt = await approved.request(path);
    assert.equal(receipt.status, 200);
    assert.match(receipt.headers.get("content-disposition"), /penpal-test-payment-/);
    assert.match(receipt.html, /^PenPal test payment record .*No money moved/);
    assert.equal((await outsider.request(path)).status, 404);
    assert.deepEqual(errors, []);
  });
