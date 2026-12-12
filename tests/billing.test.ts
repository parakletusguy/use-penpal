import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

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
  type Payment = { id: string; amountMinor: number; refundedMinor: number };
  const billing = async (account = owner) => (await db.query<{
    view: { accessUntil: string | null; renewalFailed: boolean; cancellationAt: string | null; payments: Payment[] } | null;
  }>("select public.read_research_billing($1) as view",[account])).rows[0].view;
  const receipt = async (account: string, id: string) => (await db.query<{ info: Payment | null }>(
    "select public.read_research_billing_receipt($1,$2) as info",[account,id])).rows[0].info;

  await db.exec("set role authenticated");
  await assert.rejects(() => event({ key:"early", kind:"failed", when:days(-3) }), /permission denied/);
  await assert.rejects(() => billing(owner), /permission denied/);
  await assert.rejects(() => db.query("select * from public.research_billing_events"), /permission denied/);
  await db.exec("set role service_role");
  assert.equal(await event({ key:"early", kind:"failed", when:days(-3) }), "unbound");
  await db.query(`insert into public.research_billing_subscriptions(owner_id,provider,external_key,currency,amount_minor)
    values ($1,$2,$3,'NGN',$5),($4,$2,'subscription-b','NGN',$5)`, [owner,provider,subscription,other,price]);
  assert.equal((await snapshot()).plan,"cohort");
  const failed: Event = { key:"failure", kind:"failed", when:days(-3) };
  assert.equal(await event(failed),"recorded");
  assert.equal(await event(failed),"duplicate");
  assert.equal(await event({ ...failed, subscription:"subscription-b" }),"conflict");
  assert.equal((await billing())?.renewalFailed,true);
  assert.equal((await snapshot()).plan,"cohort");

  const paid: Event = { key:"charge", kind:"paid", when:days(-2), payment:"payment-a", currency:"NGN",amount:price,
    start:days(-2),end:days(3) };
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
  assert.equal((await snapshot(days(2))).plan,"researcher");
  assert.equal((await snapshot(days(9))).plan,"free");
  assert.equal((await billing(other))?.payments.length,0);
  const result = (await db.query<{ exported: unknown }>(
    "select public.read_research_privacy_snapshot($1,null) as exported",[owner])).rows[0].exported;
  assert.match(JSON.stringify(result),new RegExp(firstReceipt.id));
  assert.doesNotMatch(JSON.stringify(result),/subscription-a|equivalent-event/);
});
