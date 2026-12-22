import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { billingProviderKey, ingestBillingDelivery, type BillingAdapter, type BillingScope } from "../lib/billing-delivery.ts";
import { startCheckout, testSettings, type PaystackRequest } from "../lib/paystack.ts";
import { paystackAdapter } from "../lib/paystack-events.ts";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

test("subscription binding uses stable provider, merchant and environment keys", () => {
  const scope: BillingScope = { provider:"sandbox-fixture", merchant:"test-merchant", mode:"sandbox" };
  // Changing the key format would orphan existing subscriptions.
  assert.equal(billingProviderKey(scope),"b1-1cfd3cb801beb6eded9b9d0a35b61fb0b267");
  assert.throws(() => billingProviderKey({ ...scope, merchant:" " }), /configuration/);
  assert.throws(() => billingProviderKey({ ...scope, provider:"!" }), /configuration/);
  assert.throws(() => billingProviderKey({ ...scope, mode:"unknown" } as unknown as BillingScope), /configuration/);
});

test("billing events reconcile duplicates and refunds without granting unpaid access or sharing receipts", async (t) => {
  const db = new PGlite({ extensions: { vector, pg_trgm } });
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;`);
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(migrations)).sort()) await db.exec(await readFile(new URL(name, migrations), "utf8"));

  const owner = "dc01904e-0a19-46a1-b192-62b6632486a2";
  const other = "5d9adbc9-e90b-4130-885a-9ea6d84bc32c";
  const provider = "sandbox-fixture";
  const subscription = "subscription-a";
  const now = Date.now();
  const days = (offset: number) => new Date(now + offset * 86_400_000).toISOString();
  const price = 180000;
  await db.query("insert into auth.users values ($1), ($2)", [owner, other]);
  await db.query("insert into public.research_access_grants values ($1,'cohort',$2)", [owner,days(8)]);

  type Event = { key: string; kind: string; when: string; subscription?: string; payment?: string; currency?: string;
    amount?: number; start?: string; end?: string; cancel?: string };
  const event = async (input: Event) => (await db.query<{ outcome: string }>(`select public.record_research_billing_event(
    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as outcome`, [
    provider,input.subscription ?? subscription,input.key,input.kind,input.when,input.payment ?? null,input.currency ?? null,
    input.amount ?? null,input.start ?? null,input.end ?? null,input.cancel ?? null,
  ])).rows[0].outcome;
  const snapshot = async (at = days(0)) => (await db.query<{ status: { plan: string; expiresAt: string | null } }>(
    "select penpal_internal.research_model_usage($1,$2) as status", [owner,at])).rows[0].status;
  type Payment = { id: string; amountMinor: number; refundedMinor: number; isTest: boolean };
  const billing = async (account = owner) => (await db.query<{
    view: { accessUntil: string | null; renewalFailed: boolean; cancellationAt: string | null; payments: Payment[] } | null;
  }>("select public.read_research_billing($1) as view",[account])).rows[0].view;
  const receipt = async (account: string, id: string) => (await db.query<{ info: Payment | null }>(
    "select public.read_research_billing_receipt($1,$2) as info",[account,id])).rows[0].info;

  const record: Parameters<typeof ingestBillingDelivery>[3] = async args => (await db.query<{ result: string }>(
    "select public.record_research_billing_event(" +
    Object.keys(args).map((key,index) => key + " => $" + (index+1)).join(",") + ") as result",
    Object.values(args))).rows[0].result;

  const bindCheckout = async (account: string, merchant: string, key: string, previous: string | null) =>
    (await db.query<{ ok: boolean }>("select public.bind_research_test_checkout($1,$2,$3,$4,$5) as ok",
      [account,merchant,key,price,previous])).rows[0].ok;
  await db.exec("set role authenticated");
  await assert.rejects(() => bindCheckout(owner,provider,"invalid",null), /permission denied/);
  await assert.rejects(() => event({ key:"early", kind:"failed", when:days(-3) }), /permission denied/);
  await assert.rejects(() => billing(owner), /permission denied/);
  await assert.rejects(() => receipt(owner,other), /permission denied/);
  await assert.rejects(() => db.query("select * from public.research_billing_events"), /permission denied/);
  await db.exec("set role service_role");

  await t.test("signed Paystack deliveries drive owner receipts, renewal access and quota enforcement", async trial => {
    await db.exec("begin");
    trial.after(async () => { await db.exec("rollback"); });
    const settings = testSettings({
      APP_URL:"http://localhost:3000", NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:54321",
      PENPAL_PAYSTACK_TEST_OWNER_ID:owner, PENPAL_PAYSTACK_TEST_CHECKOUT:"537042ca-41b0-4c43-93bb-caff1da91cf2",
      PENPAL_PAYSTACK_TEST_PLAN:"PLN_Fixture", PENPAL_PAYSTACK_TEST_INTEGRATION_ID:"805",
      PENPAL_PAYSTACK_TEST_AMOUNT_KOBO:String(price), PENPAL_PAYSTACK_TEST_SECRET:"sk_test_" + "x".repeat(32),
      PENPAL_PAYSTACK_TEST_WEBHOOK_SECRET:"whsec_" + randomBytes(24).toString("hex"),
    });
    assert.ok(settings?.checkoutId);
    const reference = "pp-" + settings.checkoutId.replaceAll("-","");
    const customer = { email:reference + "@example.test" };
    // Keep the previous monthly due date in the past, on a day every month contains.
    const previous = new Date(days(-7));
    previous.setUTCDate(Math.min(previous.getUTCDate(),28));
    const due = previous.toISOString();
    previous.setUTCMonth(previous.getUTCMonth()-1);
    const scope = { domain:"test",integration:805,currency:"NGN",amount:price };
    const plan = { ...scope,interval:"monthly",plan_code:settings.plan };
    const first = { ...scope,customer,reference,id:501,status:"success",paid_at:previous.toISOString(),plan };
    const renewed = { ...first,id:502,reference:"recurring-502",paid_at:days(-4) };
    const sub = { ...scope,customer,plan,subscription_code:"SUB_trial",status:"active",updatedAt:due };
    const invoice = { ...scope,customer,invoice_code:"INV_trial",subscription:sub,
      period_start:due,period_end:days(20),paid:false };
    const redirect = "https://checkout.paystack.com/local-fixture";
    const responses = new Map<string,unknown>([
      ["/plan/" + settings.plan, plan], ["/transaction/initialize", { reference,authorization_url:redirect }],
      ["/transaction/verify/" + reference,first], ["/transaction/verify/" + renewed.reference,renewed],
      ["/subscription/SUB_trial",sub],
    ]);
    const api: PaystackRequest = async path => {
      assert.ok(responses.has(path),"Unexpected provider request");
      return { status:true,data:responses.get(path) };
    };
    const signed = async (event: string, data: object, tamper = false) => {
      const bytes = Buffer.from(JSON.stringify({ event,data }));
      const timestamp = Math.floor(Date.now()/1000);
      const mac = createHmac("sha512",settings.signingSecret).update(timestamp + ".").update(bytes).digest("hex");
      const headers = new Headers({ "Paystack-Signature":"t=" + timestamp + ",v1=whk_trial:" + mac });
      return ingestBillingDelivery(tamper ? Buffer.concat([bytes,Buffer.from(" ")]) : bytes,
        headers,paystackAdapter(settings,api),record);
    };
    // Probe one unit above the cohort daily cap without consuming quota or triggering a cooldown.
    const reserve = async (account = owner) => {
      await db.exec("savepoint quota_probe");
      const result = await db.query<{ outcome: string }>(
        "select public.reserve_research_model_usage($1,gen_random_uuid(),'gpt-6.1-terra','claim-check',600001) as outcome",
        [account]);
      await db.exec("rollback to savepoint quota_probe; release savepoint quota_probe");
      return result.rows[0].outcome;
    };

    assert.equal(await signed("charge.success",first),"unbound");
    assert.equal(await startCheckout(settings,owner,api,async row => {
      assert.equal(await bindCheckout(row.owner_id,row.provider,row.external_key,null),true);
    }),redirect);
    const merchant = billingProviderKey(settings);
    const secondKey = "PLN_Second.pp-" + "c".repeat(32);
    const previousId = (await db.query<{ id: string }>(
      "select id from public.research_billing_subscriptions where owner_id = $1 and provider = $2",[owner,merchant])).rows[0].id;
    assert.equal(await bindCheckout(owner,merchant,secondKey,null),false,"two simultaneous first checkouts");
    assert.equal(await bindCheckout(owner,merchant,secondKey,previousId),false,"first charge has not arrived");
    assert.equal(await signed("charge.success",first,true),"unverified");
    assert.equal((await billing())?.payments.length,0);
    assert.equal(await signed("charge.success",first),"recorded");
    assert.equal(await signed("charge.success",first),"duplicate");
    assert.equal(await signed("invoice.payment_failed",invoice),"recorded");
    assert.equal((await billing())?.renewalFailed,true);
    assert.equal((await snapshot(new Date(Date.parse(due)-1).toISOString())).plan,"researcher");
    assert.equal((await snapshot(due)).plan,"cohort");
    assert.equal(await reserve(),"limited");

    assert.equal(await signed("invoice.update",{ ...invoice,paid:true,transaction:renewed }),"recorded");
    assert.equal(await signed("invoice.payment_failed",invoice),"duplicate");
    const active = (await billing())!;
    assert.equal(active.renewalFailed,false);
    assert.equal(Date.parse(active.accessUntil!),Date.parse(invoice.period_end));
    assert.equal(active.payments.length,2);
    assert.equal(await bindCheckout(owner,merchant,secondKey,previousId),false,"active period");
    for (const item of active.payments) {
      assert.equal(item.isTest,true);
      assert.deepEqual(await receipt(owner,item.id),item);
      assert.equal(await receipt(other,item.id),null);
    }
    assert.equal(await billing(other),null);
    assert.equal(await reserve(other),"limited");
    assert.equal(await reserve(),"reserved");

    const cancelled = { ...sub,status:"non-renewing",updatedAt:days(-3),next_payment_date:days(6) };
    responses.set("/subscription/SUB_trial",cancelled);
    assert.equal(await signed("subscription.not_renew",cancelled),"recorded");
    assert.equal(Date.parse((await billing())!.accessUntil!),Date.parse(cancelled.next_payment_date));
    assert.equal((await snapshot(days(5))).plan,"researcher");
    assert.equal((await snapshot(days(6))).plan,"cohort");
    assert.equal((await snapshot(days(9))).plan,"free");

    const partial = { ...scope,status:"processed",transaction:renewed.id,transaction_reference:renewed.reference,
      id:801,amount:5000,refunded_at:days(-2) };
    const balance = { ...partial,id:802,amount:price-partial.amount,refunded_at:days(-1) };
    const refundPath = "/refund?transaction=502&currency=NGN&perPage=50&page=1";
    responses.set(refundPath,[partial]);
    assert.equal(await signed("refund.processed",partial),"recorded");
    assert.equal((await receipt(owner,active.payments[0].id))?.refundedMinor,partial.amount);
    assert.equal(await reserve(),"reserved");
    responses.set(refundPath,[balance,partial]);
    assert.equal(await signed("refund.processed",balance),"recorded");
    assert.equal(await signed("refund.processed",partial),"duplicate");
    assert.equal((await receipt(owner,active.payments[0].id))?.refundedMinor,price);
    assert.equal((await receipt(owner,active.payments[1].id))?.refundedMinor,0);
    assert.equal((await billing())?.accessUntil,null);
    assert.equal((await snapshot()).plan,"cohort");
    assert.equal(await reserve(),"limited");
    assert.equal(await bindCheckout(owner,merchant,secondKey,other),false,"stale prior subscription");
    assert.equal(await bindCheckout(owner,merchant,secondKey,previousId),true,"confirmed prior trial and no paid access");
    assert.equal(await bindCheckout(owner,merchant,"PLN_Third.pp-" + "f".repeat(32),previousId),false,"stale concurrent switch");
  });

  assert.equal(await event({ key:"early", kind:"failed", when:days(-3) }), "unbound");
  assert.equal(await billing(),null);
  await db.query(`insert into public.research_billing_subscriptions(owner_id,provider,external_key,currency,amount_minor,created_at)
    values ($1,$2,$3,'NGN',$5,$6),($4,$2,'subscription-b','NGN',$5,$6)`, [owner,provider,subscription,other,price,days(-4)]);
  assert.deepEqual(await billing(),{ accessUntil:null,renewalFailed:false,cancellationAt:null,payments:[] });
  assert.equal((await snapshot()).plan,"cohort");
  const failed: Event = { key:"failure", kind:"failed", when:days(-3) };
  assert.equal(await event(failed),"recorded");
  assert.equal(await event(failed),"duplicate");
  assert.equal(await event({ ...failed, subscription:"subscription-b" }),"conflict");
  assert.equal((await billing())?.renewalFailed,true);
  assert.equal((await snapshot()).plan,"cohort");

  const paid: Event = { key:"charge", kind:"paid", when:days(-2), payment:"payment-a", currency:"NGN",amount:price,
    start:days(-2),end:days(3) };

  await t.test("a full refund delivered before the charge keeps the account free when its receipt arrives", async trial => {
    await db.exec("begin");
    trial.after(async () => { await db.exec("rollback"); });
    const accountPlan = async () => (await db.query<{ plan: string }>(
      "select public.read_research_account_usage($1)->>'plan' as plan",[other])).rows[0].plan;
    const match = { subscription:"subscription-b",payment:"reversed-charge",amount:price,currency:"NGN" };
    assert.equal(await accountPlan(),"free");
    assert.equal(await event({ ...match,key:"refund-before-charge",kind:"refund",when:days(-1) }),"recorded");
    assert.equal(await accountPlan(),"free");
    assert.equal((await billing(other))?.accessUntil,null);
    assert.deepEqual((await billing(other))?.payments,[]);
    // The original charge covers today but was already fully refunded before the ledger received it.
    assert.equal(await event({ ...paid,...match,key:"delayed-charge" }),"recorded");
    assert.equal(await accountPlan(),"free");
    const history = (await billing(other))!;
    assert.equal(history.accessUntil,null);
    assert.equal(history.payments.length,1);
    const [payment] = history.payments;
    assert.equal(payment.amountMinor,price);
    assert.equal(payment.refundedMinor,price);
    assert.deepEqual(await receipt(other,payment.id),payment);
    assert.equal(await receipt(owner,payment.id),null);
  });

  assert.equal(await event({ ...paid, amount:1 }),"invalid");
  assert.equal(await event({ ...paid, currency:"USD" }),"invalid");
  assert.equal(await event(paid),"recorded");
  assert.equal((await snapshot()).plan,"researcher");
  const [firstReceipt] = (await billing())!.payments;
  assert.equal(await event({ ...paid, key:"different-account-claim", subscription:"subscription-b" }),"conflict");
  assert.equal(await event({ ...paid, key:"equivalent-event" }),"recorded");
  assert.equal(await event({ ...paid, key:"inconsistent-event", end:days(4) }),"conflict");
  assert.deepEqual((await billing())?.payments,[firstReceipt]);
  assert.equal((await billing())?.renewalFailed,false);
  assert.equal(await receipt(other,firstReceipt.id),null);
  assert.equal((await receipt(owner,firstReceipt.id))?.amountMinor,price);

  // A failed renewal does not end the paid period early or extend it by a grace period.
  const renewal = { key:"retry-needed", kind:"failed", when:days(-1.8) };
  assert.equal(await event(renewal),"recorded");
  assert.equal(await event(renewal),"duplicate");
  assert.equal((await billing())?.renewalFailed,true);
  assert.equal(Date.parse((await billing())!.accessUntil!),Date.parse(paid.end!));
  assert.equal((await snapshot(new Date(Date.parse(paid.end!) - 1).toISOString())).plan,"researcher");
  assert.equal((await snapshot(paid.end)).plan,"cohort");

  const refund: Event = { key:"partial", kind:"refund", when:days(-1.2), payment:"payment-a", currency:"NGN",amount:5000 };
  assert.equal(await event(refund),"recorded");
  assert.equal(await event({ ...refund,key:"older-refund",when:days(-1.5),amount:4000 }),"recorded");
  assert.equal(await event({ ...refund,key:"oversized-refund",amount:price+1 }),"invalid");
  assert.equal((await receipt(owner,firstReceipt.id))?.refundedMinor,5000);
  assert.equal((await snapshot()).plan,"researcher");
  assert.equal(await event({ key:"cancel",kind:"cancel",when:days(-1),cancel:days(1) }),"recorded");
  assert.equal(await event({ key:"old-resume",kind:"resume",when:days(-1.1) }),"recorded");
  assert.equal(Date.parse((await billing())!.accessUntil!),Date.parse(days(1)));
  assert.equal((await snapshot(days(2))).plan,"cohort");

  await t.test("billing follows the paid subscription across abandoned checkouts and replacement refunds", async () => {
    const original = (await billing())!;
    assert.equal(original.renewalFailed,true);
    assert.equal(Date.parse(original.cancellationAt!),Date.parse(days(1)));
    const checkout = "new-checkout";
    await db.exec("begin");
    try {
      await db.query(`insert into public.research_billing_subscriptions(owner_id,provider,external_key,currency,amount_minor)
        values ($1,$2,$3,'NGN',$4)`, [owner,provider,checkout,price]);
      assert.deepEqual(await billing(),original);
      assert.equal(await event({ subscription:checkout,key:"declined",kind:"failed",when:days(-0.8) }),"recorded");
      assert.deepEqual(await billing(),original);

      const replacement = { ...paid,subscription:checkout,key:"replacement",payment:"replacement-payment",
        when:days(-0.7),start:days(-0.7),end:days(7) };
      assert.equal(await event(replacement),"recorded");
      const active = (await billing())!;
      assert.equal(active.renewalFailed,false);
      assert.equal(active.cancellationAt,null);
      assert.equal(Date.parse(active.accessUntil!),Date.parse(days(7)));
      assert.equal(active.payments.length,original.payments.length+1);

      // At equal access ends the more recent event breaks the tie until its payment is fully refunded.
      assert.equal(await event({ subscription:checkout,key:"replacement-cancel",kind:"cancel",
        when:days(-0.6),cancel:days(1) }),"recorded");
      assert.equal((await billing())?.renewalFailed,false);
      assert.equal(await event({ ...refund,subscription:checkout,key:"replacement-refund",
        payment:replacement.payment,amount:price,when:days(-0.5) }),"recorded");
      const restored = (await billing())!;
      assert.deepEqual(restored,{ ...original,payments:restored.payments });
      assert.equal(restored.payments.length,active.payments.length);
      assert.equal(restored.payments.find(p => p.id !== firstReceipt.id)?.refundedMinor,price);
      assert.equal((await billing(other))?.payments.length,0);

      // After expiry, a later empty checkout must not mask the last meaningful signal either.
      assert.equal(await event({ key:"ended",kind:"cancel",when:days(-0.4),cancel:days(-0.1) }),"recorded");
      const ended = (await billing())!;
      assert.equal(ended.accessUntil,null);
      assert.equal(ended.renewalFailed,true);
      assert.equal(Date.parse(ended.cancellationAt!),Date.parse(days(-0.1)));
      await db.query(`insert into public.research_billing_subscriptions(owner_id,provider,external_key,currency,amount_minor)
        values ($1,$2,'pending-checkout','NGN',$3)`, [owner,provider,price]);
      assert.deepEqual(await billing(),ended);
    } finally {
      await db.exec("rollback");
    }
  });

  assert.equal(await event({ key:"resume",kind:"resume",when:days(-0.9) }),"recorded");
  assert.equal(Date.parse((await billing())!.accessUntil!),Date.parse(days(3)));

  assert.equal(await event({ ...refund, key:"refund-arrives-first", when:days(-0.7), payment:"payment-b",amount:price }),"recorded");
  assert.equal(await event({ ...paid, key:"refund-bound-elsewhere", when:days(-0.8), payment:"payment-b",subscription:"subscription-b" }),"conflict");
  assert.equal(await event({ ...paid, key:"backfilled-charge", when:days(-0.8), payment:"payment-b",start:days(-1),end:days(5) }),"recorded");
  assert.equal(await event({ ...refund, key:"full-refund",when:days(-0.6),amount:price }),"recorded");
  assert.equal((await snapshot()).plan,"cohort");
  assert.equal((await billing())?.payments.every((item) => item.amountMinor === item.refundedMinor),true);
  assert.equal(await event({ key:"renewal-failed",kind:"failed",when:days(-0.5) }),"recorded");
  assert.equal((await billing())?.renewalFailed,true);
  assert.equal((await snapshot()).plan,"cohort");
  assert.equal(await event({ ...paid,key:"renewed",when:days(-0.4),payment:"payment-c",start:days(1),end:days(4) }),"recorded");
  assert.equal((await snapshot()).plan,"cohort");
  assert.equal((await billing())?.renewalFailed,false);
  assert.equal(await event({ ...renewal, key:"late-failure", when:days(-0.45) }),"recorded");
  assert.equal((await billing())?.renewalFailed,false);
  assert.equal((await snapshot(days(2))).plan,"researcher");
  assert.equal((await snapshot(days(9))).plan,"free");
  assert.equal((await billing(other))?.payments.length,0);
  const result = (await db.query<{ exported: unknown }>(
    "select public.read_research_privacy_snapshot($1,null) as exported",[owner])).rows[0].exported;
  assert.match(JSON.stringify(result),new RegExp(firstReceipt.id));
  assert.doesNotMatch(JSON.stringify(result),/subscription-a|equivalent-event/);

  const secret = randomBytes(32);
  const sign = (body: Uint8Array) => createHmac("sha256",secret).update(body).digest();
  // Test-only signature format. No provider account or live endpoint is involved.
  const adapter: BillingAdapter = {
    provider, mode:"sandbox", merchant:"test-merchant",
    async verify(raw, headers) {
      const signature = Buffer.from(headers.get("test-signature") ?? "", "hex");
      const expected = sign(raw);
      if (signature.length !== expected.length || !timingSafeEqual(expected,signature)) return null;
      return JSON.parse(new TextDecoder().decode(raw));
    },
  };
  let writes = 0;
  const deliver = async (event: object, changes: { mode?: string; merchant?: string; tampered?: boolean } = {},
    receiver: BillingAdapter = adapter) => {
    const bytes = Buffer.from(JSON.stringify({ merchant:changes.merchant ?? receiver.merchant,
      mode:changes.mode ?? receiver.mode,event },null,2));
    const headers = new Headers({ "test-signature":sign(bytes).toString("hex") });
    if (changes.tampered) bytes[1] = 32;
    return ingestBillingDelivery(bytes,headers,receiver,async args => {
      writes++;
      return record(args);
    });
  };
  const charge = { eventKey:"fixture-charge", subscriptionKey:"subscription-b", occurredAt:days(-3),
    kind:"paid", currency:"NGN", amountMinor:price, paymentKey:"fixture-payment", periodStart:days(-3), periodEnd:days(4) };
  for (const changes of [{tampered:true},{mode:"live"},{merchant:"different"}]) {
    assert.equal(await deliver(charge,changes),"unverified");
  }
  for (const invalid of [{ownerId:owner},{provider:"different"},{periodEnd:days(-4)},{amountMinor:1.5},
      {eventKey:" "},{kind:"cancel"},{paymentKey:" key"},{kind:"unknown"}]) {
    assert.equal(await deliver({...charge,...invalid}),"invalid");
  }
  assert.equal(writes,0);
  // A legacy provider-only binding cannot prove the merchant or the environment.
  assert.equal(await deliver(charge),"unbound");
  const bind = async (account: string, scope: BillingScope, externalKey = charge.subscriptionKey) => db.query(
    `insert into public.research_billing_subscriptions(owner_id,provider,external_key,currency,amount_minor)
      values ($1,$2,$3,$4,$5)`, [account,billingProviderKey(scope),externalKey,charge.currency,price]);
  await bind(other,adapter);
  const live: BillingAdapter = { ...adapter, mode:"live" };
  assert.equal(await deliver(charge,{},live),"unbound");
  assert.equal(await deliver(charge,{},{...adapter,merchant:"another-merchant"}),"unbound");
  assert.equal(await deliver(charge,{},{...adapter,provider:"other-fixture"}),"unbound");
  assert.equal(await deliver({...charge,subscriptionKey:"unregistered"}),"unbound");
  assert.equal(await deliver({...charge,amountMinor:price-1}),"invalid");
  assert.equal(await deliver({...charge,currency:"USD"}),"invalid");
  assert.equal((await billing(other))?.accessUntil,null);
  assert.equal(await deliver(charge),"recorded");
  assert.equal(await deliver(charge),"duplicate");
  assert.equal(await deliver({...charge,periodEnd:days(5)}),"conflict");
  const control = {subscriptionKey:"subscription-b",occurredAt:days(-2)};
  assert.equal(await deliver({...control,eventKey:"fixture-cancel",kind:"cancel",cancelAt:days(-1)}),"recorded");
  assert.equal((await billing(other))?.accessUntil,null);
  assert.equal(await deliver({...control,eventKey:"fixture-resume",kind:"resume",occurredAt:days(-1)}),"recorded");
  assert.equal(Date.parse((await billing(other))!.accessUntil!),Date.parse(days(4)));
  const reversal = { ...control,kind:"refund",currency:"NGN",paymentKey:charge.paymentKey,amountMinor:price,
    eventKey:"fixture-refund",occurredAt:days(-0.5) };
  assert.equal(await deliver(reversal),"recorded");
  assert.equal(await deliver(reversal),"duplicate");
  assert.equal((await billing(other))?.accessUntil,null);
  assert.equal(await deliver({...control,eventKey:"fixture-failed",kind:"failed",occurredAt:days(-0.1)}),"recorded");
  const final = (await billing(other))!;
  assert.equal(final.renewalFailed,true);
  assert.equal(final.payments.length,1);
  assert.equal(final.payments[0].refundedMinor,price);
  assert.equal(await receipt(owner,final.payments[0].id),null);
  assert.equal((await snapshot()).plan,"cohort");

  // Identical external IDs can coexist in two independently verified environments.
  await bind(owner,live);
  assert.equal(await deliver(charge,{},live),"recorded");
  assert.equal(await deliver(charge,{},live),"duplicate");
  assert.equal((await snapshot()).plan,"researcher");
  assert.equal((await billing(other))?.accessUntil,null);
  assert.equal(await deliver(reversal),"duplicate");
  assert.equal((await snapshot()).plan,"researcher");
  assert.equal(await deliver(reversal,{},live),"recorded");
  assert.equal((await snapshot()).plan,"cohort");
  assert.deepEqual(await receipt(owner,firstReceipt.id),{ ...firstReceipt, refundedMinor:price });
  assert.equal(await receipt(other,firstReceipt.id),null);

  await t.test("only trial bindings label their own receipts, history and account export as test payments", async () => {
    const paystack: BillingAdapter = { ...adapter,provider:"paystack",merchant:"123456" };
    const reference = "pp-" + "abcd1234".repeat(4);
    const trialKey = "PLN_Trial7." + reference;
    const examples = [trialKey, "PLN_Trial7X" + reference, trialKey + "0", "PLN_Trial7.pp-" + "A".repeat(32)];
    const previous = (await billing())!.payments;
    assert.ok(previous.every(p => p.isTest === false));
    const otherHistory = await billing(other);
    for (const [index,key] of examples.entries()) {
      await bind(owner,paystack,key);
      assert.equal(await deliver({ ...charge,subscriptionKey:key,eventKey:"trial-" + index,
        paymentKey:"trial-payment-" + index,occurredAt:days(-0.3+index/100) },{},paystack),"recorded");
      const payment = (await billing())!.payments[0];
      assert.equal(payment.isTest,key === trialKey);
      assert.deepEqual(await receipt(owner,payment.id),payment);
      assert.equal(await receipt(other,payment.id),null);
    }
    assert.equal(await deliver({ ...reversal,subscriptionKey:trialKey,eventKey:"trial-refund",
      paymentKey:"trial-payment-0",occurredAt:days(-0.1) },{},paystack),"recorded");
    const history = (await billing())!;
    const marked = history.payments.filter(p => p.isTest);
    assert.equal(marked.length,1);
    assert.equal(marked[0].refundedMinor,price);
    assert.deepEqual(await receipt(owner,marked[0].id),marked[0]);
    assert.deepEqual(history.payments.slice(examples.length),previous);
    assert.deepEqual(await billing(other),otherHistory);
    const exported = (await db.query<{ billing: unknown }>(
      "select public.read_research_privacy_snapshot($1,null)#>'{data,account,privacy,billing}' as billing",
      [owner])).rows[0].billing;
    assert.deepEqual(exported,history);
    assert.doesNotMatch(JSON.stringify(exported),/PLN_Trial7|trial-payment-/);
  });
});
