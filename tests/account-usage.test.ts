import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { modelEstimate, type ModelUsage, type ModelUsageGuard } from "../lib/model-budget.ts";
import { requestStructuredEvidence } from "../lib/openai-structured.ts";

test("Etta requests standard processing without cache writes and holds uncertain charges for reconciliation", async t => {
  const input = { claim: "Example", evidence: "Sample passage", access: "excerpt", reasonLabels: {} };
  const task = { skill: "claim-check" as const, instructions: ["Return JSON"], input, schema: {} };
  const details = { cached_tokens: 0, cache_write_tokens: 0, cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 0 } };
  const usage = { total_tokens: 1500, input_tokens: 1300, output_tokens: 200, input_tokens_details: details };
  const output = [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "{}" }] }];
  const seen: unknown[] = [];
  const guard: ModelUsageGuard = async (_model, _estimate, execute) => execute((report, breakdown) => {
    assert.deepEqual(report, { outcome: "reported", units: 1500 });
    seen.push(breakdown);
  });
  const answers = [
    { service_tier: "default", usage },
    { service_tier: "priority", usage },
    { usage },
    ...[{ ...details, cache_write_tokens: 1024, cache_write_tokens_details: { ttl_30m_tokens: 1024, ttl_12h_tokens: 0 } },
      { ...details, cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 32 } },
      { cached_tokens: 0 }, { ...details, cache_write_tokens: "0" }]
      .map(input_tokens_details => ({ service_tier: "default", usage: { ...usage, input_tokens_details } })),
  ];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.service_tier, "default");
    assert.deepEqual(body.prompt_cache_options, { mode: "explicit" });
    assert.equal(typeof body.input, "string");
    assert.equal(body.store, false);
    return Response.json({ model: body.model, ...answers.shift(), status: "completed", output });
  });
  const count = answers.length;
  for (let i = 0; i < count; i++) {
    const result = await requestStructuredEvidence("fixture", new AbortController().signal, task, guard);
    assert.equal(result.tokens, 1500);
    assert.equal(seen.length, i + 1);
    assert.deepEqual(seen[i], i === 0 ? usage : undefined);
  }
});

test("claim evidence requires the requested model before pricing or accepting a response", async t => {
  const input = { claim: "Example", evidence: "Sample passage", access: "excerpt", reasonLabels: {} };
  const task = { skill: "claim-check" as const, instructions: ["Return JSON"], input, schema: {} };
  const received: unknown[] = [];
  const guard: ModelUsageGuard = (_model, _estimate, execute) => execute((report, breakdown) => received.push({ report, breakdown }));
  const models = ["another-model", "gpt-6.1-terra-other", undefined];
  t.mock.method(globalThis, "fetch", async () => Response.json({
    model: models.shift(), status: "completed", service_tier: "default",
    output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "{}" }] }],
    usage: { total_tokens: 21, input_tokens: 20, output_tokens: 1, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } },
  }));
  for (let i = 0; i < 3; i++) {
    await assert.rejects(requestStructuredEvidence("fixture", new AbortController().signal, task, guard), /Incomplete evidence/);
    assert.deepEqual(received[i], { report: { outcome: "reported", units: 21 }, breakdown: undefined });
  }
});

test("provider usage is captured before result validation and rejected requests release the estimate", async (t) => {
  const estimates: number[] = [];
  const settled: ModelUsage[] = [];
  const guard: ModelUsageGuard = async (model, estimate, execute) => {
    assert.equal(model, "gpt-6.1-terra");
    estimates.push(estimate);
    return execute((usage) => settled.push(usage));
  };
  const task = { skill: "claim-check" as const, instructions: ["Return JSON"],
    input: { claim: "Àjọṣepọ̀", evidence: "Sample", access: "excerpt", reasonLabels: {} }, schema: {} };
  const invoke = () => requestStructuredEvidence("test-key", new AbortController().signal, task, guard);
  t.mock.method(globalThis, "fetch", async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(estimates.at(-1), modelEstimate(init?.body as string, 400));
    return Response.json({ status: "incomplete", usage: { total_tokens: 72 } });
  });
  await assert.rejects(invoke, /Incomplete evidence/);
  assert.deepEqual(settled, [{ outcome: "reported", units: 72 }]);
  t.mock.restoreAll();
  const warning = t.mock.method(console, "warn", () => undefined);
  let rejection = { error: { code: "insufficient_quota", message: "private provider message" } };
  t.mock.method(globalThis, "fetch", async () => Response.json(rejection, {
    status: rejection.error.code === "insufficient_quota" ? 429 : 503,
  }));
  await assert.rejects(invoke, /unavailable/);
  assert.deepEqual(settled.at(-1), { outcome: "rejected", units: 0 });
  assert.deepEqual(warning.mock.calls[0].arguments, [{
    event: "etta.model.provider_rejected", task: "claim_support", model: "gpt-6.1-terra",
    httpStatus: 429, code: "insufficient_quota",
  }]);
  rejection = { error: { code: "unrecognized private text", message: "private provider message" } };
  await assert.rejects(invoke, /unavailable/);
  assert.deepEqual(warning.mock.calls[1].arguments, [{
    event: "etta.model.provider_rejected", task: "claim_support", model: "gpt-6.1-terra",
    httpStatus: 503, code: null,
  }]);
  assert.equal(settled.length, 2);
  assert.equal(estimates.length, 3);
});

test("account quotas enforce both UTC limits, immutable settlement and private plan grants", async (t) => {
  const db = new PGlite({ extensions: { vector, pg_trgm } });
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;`);
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(migrations)).sort()) await db.exec(await readFile(new URL(name, migrations), "utf8"));
  const owner = "02706769-7c85-4852-90c9-0de727653ca6";
  const other = "efec39b9-c89d-4876-8079-78ed7e504857";
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  await db.exec("update public.research_usage_plans set daily_units=100, monthly_units=150 where plan='free'");
  const id = (index: number) => "a04ce4b9-f04a-4a92-a111-" + String(index).padStart(12, "0");
  const reserve = async (index: number, units: number, account = owner) => (await db.query<{ result: string }>(
    "select public.reserve_research_model_usage($1,$2,'gpt-6.1-terra','claim-check',$3) as result", [account,id(index),units])).rows[0].result;
  const settle = async (index: number, units: number | null, outcome = "reported", account = owner) => (await db.query<{ result: boolean }>(
    "select public.settle_research_model_usage($1,$2,$3,$4) as result", [account,id(index),outcome,units])).rows[0].result;
  const snapshot = async (account = owner) => (await db.query<{ result: { plan: string; day: { reported: number; reserved: number; unconfirmed: number; resetsAt: string };
    month: { reported: number }; evidenceAttempts: number } }>("select public.read_research_account_usage($1) as result", [account])).rows[0].result;
  const cool = () => db.query("update public.research_evidence_model_usage set last_started_at=clock_timestamp()-interval '11 seconds' where owner_id=$1", [owner]);

  await db.exec("set role authenticated");
  await assert.rejects(snapshot, /permission denied/);
  await assert.rejects(() => db.query("select * from public.research_model_reservations"), /permission denied/);
  await assert.rejects(() => reserve(1, 80), /permission denied/);
  await db.exec("set role service_role");
  assert.equal(await reserve(1, 80), "reserved");
  assert.equal(await reserve(1, 80), "duplicate");
  assert.equal(await reserve(2, 30), "limited");
  assert.equal(await settle(1, 20, "reported", other), false);
  assert.equal((await snapshot(other)).day.reserved, 0);
  assert.equal((await snapshot()).day.reserved, 80);
  assert.equal(await settle(1, 20), true);
  assert.equal(await settle(1, 20), true);
  assert.equal(await settle(1, 0, "rejected"), false);
  assert.equal(await reserve(3, 30), "limited");
  await cool();
  assert.equal(await reserve(3, 80), "reserved");
  assert.equal(await settle(3, 0, "rejected"), true);
  await cool();
  assert.equal(await reserve(4, 70), "reserved");
  assert.equal(await settle(4, null, "unconfirmed"), true);
  assert.equal((await snapshot()).day.reported, 20);
  assert.equal((await snapshot()).day.unconfirmed, 70);
  assert.equal((await snapshot()).evidenceAttempts, 3);
  assert.match((await snapshot()).day.resetsAt, /T00:00:00/);
  await db.exec("reset role");
  const isFirstDay = (await db.query<{ first: boolean }>("select extract(day from clock_timestamp() at time zone 'UTC')=1 as first")).rows[0].first;
  await db.query(`insert into public.research_model_reservations values
    ($1,$2,date_trunc('month',clock_timestamp() at time zone 'UTC') at time zone 'UTC','gpt-6.1-terra','claim-check',59)`, [id(5), owner]);
  await db.query("insert into public.research_model_settlements(owner_id,reservation_id,outcome,actual_units) values ($1,$2,'reported',59)", [owner,id(5)]);
  await db.query("insert into public.research_access_grants values ($1,'cohort',clock_timestamp()-interval '1 hour')", [owner]);
  await db.exec("set role service_role");
  await cool();
  assert.equal((await snapshot()).plan, "free");
  assert.equal((await snapshot()).month.reported, 79);
  if (!isFirstDay) assert.ok((await snapshot()).day.reported + (await snapshot()).day.unconfirmed + 2 <= 100);
  assert.equal(await reserve(6, 2), "limited");
  await db.exec("reset role");
  await db.query("update public.research_access_grants set expires_at=clock_timestamp()+interval '2 hours' where owner_id=$1", [owner]);
  await db.exec("set role service_role");
  assert.equal((await snapshot()).plan, "cohort");
  assert.equal(await reserve(6, 120), "reserved");
  await assert.rejects(() => db.query("update public.research_model_settlements set actual_units=0"), /permission denied/);
});
