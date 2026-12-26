import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { recordSignal, signalRequest, type ModelObservation, type SignalRequest } from "../lib/etta-monitor.ts";
import { ettaPlans } from "../lib/etta-policy.ts";
import { markModelFailure, scopedModelGuard, withEttaRequest } from "../lib/etta-run.ts";
import { ModelBudgetExceeded } from "../lib/model-budget.ts";

const policy = JSON.stringify({ errorsPer15Minutes: 2, dailyUsd: 0.3 });
const failed = { failed: true, estimatedUsd: null, unpriced: false };
const event = (usd: number | null) => signalRequest(policy, "model", { ...failed, estimatedUsd: usd })!;

test("service monitoring is opt-in and each rule controls its own signals", () => {
  for (const value of ["", undefined, "   "]) assert.equal(signalRequest(value, "model", failed), null);
  for (const value of ["{", "{}", '{"dailyUsd":0}', '{"errorsPer15Minutes":2.1}', '{"dailyUsd":2,"other":1}']) {
    assert.throws(() => signalRequest(value, "model", failed));
  }
  assert.equal(signalRequest('{"dailyUsd":1}', "analysis", failed), null);
  assert.equal(signalRequest('{"errorsPer15Minutes":1}', "model", { ...failed, failed: false, unpriced: true }), null);
  const request = signalRequest(policy, "scanner", failed)!;
  assert.notEqual(request.p_event_key, event(null).p_event_key);
  assert.deepEqual(Object.keys(request).sort(), ["p_daily_usd", "p_error_count", "p_estimated_usd",
    "p_event_key", "p_failed", "p_service", "p_unpriced"]);
});

test("the operator receives only valid threshold metadata, even if a sink leaks private text", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const error = t.mock.method(console, "error", () => {});
  const input = event(0.3);
  const startsAt = "2026-12-17T00:00:00+00:00";
  await recordSignal(input, async () => [{ metric: "estimated_usd", startsAt }]);
  await recordSignal(input, async () => [{ metric: "errors", startsAt, body: "private" }]);
  await recordSignal(input, async () => { throw new Error("private"); });
  assert.deepEqual(warn.mock.calls.map(c => c.arguments[0]), [
    { event: "etta.alert", metric: "estimated_usd", service: "model", threshold: 0.3, startsAt },
  ]);
  assert.deepEqual(error.mock.calls.map(c => c.arguments[0]),
    Array(2).fill({ event: "etta.monitor.unavailable", service: "model" }));
});

test("degraded success counts as an error, local limits do not, cancellation retains cost coverage", async t => {
  t.mock.method(console, "info", () => {});
  const seen: ModelObservation[] = [];
  const task = "evidence-search";
  for (const scenario of ["limited", "degraded", "cancelled", "rejected", "manual"]) {
    const controller = new AbortController();
    const run = withEttaRequest([task], async () => {
      if (scenario === "manual") return new Response();
      const guard = scopedModelGuard(task, async (_model, _estimate, execute) => {
        if (scenario === "limited") throw new ModelBudgetExceeded();
        return execute(() => {});
      }, observation => seen.push(observation));
      try {
        await guard(ettaPlans[task].model, 30, async report => {
          if (scenario === "rejected") return report({ outcome: "rejected", units: 0 });
          report({ outcome: "reported", units: 3 });
          if (scenario === "cancelled") controller.abort();
        }, task);
        if (scenario === "degraded") markModelFailure();
      } catch (error) {
        if (!(error instanceof ModelBudgetExceeded) && !controller.signal.aborted) throw error;
      }
      return new Response();
    });
    await run(new Request("https://example.test", { signal: controller.signal }), null);
  }
  assert.deepEqual(seen, [{ ...failed, unpriced: true }, { ...failed, unpriced: true, failed: false }, failed]);
});

test("private counters cross once, isolate services, expire stale keys and resist replays", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema penpal_internal; grant usage on schema penpal_internal to service_role;`);
    await db.exec(await readFile(new URL("../supabase/migrations/20261217215900_service_alerts.sql", import.meta.url), "utf8"));
    const send = async (v: SignalRequest) => (await db.query<{ result: {metric:string; startsAt:string}[] }>(
      "select public.record_research_service_signal($1,$2,$3,$4,$5,$6,$7) as result",
      [v.p_event_key, v.p_service, v.p_failed, v.p_estimated_usd, v.p_unpriced, v.p_daily_usd, v.p_error_count]
    )).rows[0].result;
    for (const role of ["anon", "authenticated"]) {
      await db.exec("set role " + role);
      await assert.rejects(send(event(1)), /permission denied/);
      await assert.rejects(db.query("select * from penpal_internal.etta_monitor_windows"), /permission denied/);
      await db.exec("reset role");
    }
    await db.exec(`insert into penpal_internal.etta_monitor_keys values (gen_random_uuid(),current_date-4);
      insert into penpal_internal.etta_monitor_windows values (now()-interval '4 days','errors','scanner',1,false);
      set role service_role;`);
    await assert.rejects(send({ ...event(0.1), p_service: "scanner" }), /Invalid service observation/);
    await assert.rejects(send({ ...event(0.1), p_unpriced: true }), /Invalid service observation/);
    await assert.rejects(send({ ...event(1), p_estimated_usd: -1 }), /Invalid service observation/);
    await db.exec("begin"); // Hold the UTC reporting window fixed across these observations.
    const first = event(0.1);
    assert.deepEqual(await send(first), []);
    assert.deepEqual(await send(first), []);
    assert.deepEqual(await send(signalRequest(policy, "scanner", failed)!), []);
    const second = await send(event(0.2));
    assert.deepEqual(second.map(a => a.metric), ["errors", "estimated_usd"]);
    assert.equal(new Date(second[0].startsAt).getUTCMinutes() % 15, 0);
    assert.match(second[1].startsAt, /T00:00:00/);
    assert.deepEqual(await send(event(1)), []);
    const unknown = { ...failed, failed: false, unpriced: true };
    assert.deepEqual((await send(signalRequest(policy, "model", unknown)!)).map(a => a.metric), ["unpriced"]);
    assert.deepEqual(await send(signalRequest(policy, "model", unknown)!), []);
    assert.deepEqual((await send(signalRequest(policy, "scanner", failed)!)).map(a => a.metric), ["errors"]);
    assert.deepEqual((await db.query("select count(*)::int as n from penpal_internal.etta_monitor_keys")).rows, [{ n: 7 }]);
    assert.deepEqual((await db.query("select count(*)::int as n from penpal_internal.etta_monitor_windows")).rows, [{ n: 4 }]);
    await db.exec("rollback");
  } finally { await db.close(); }
});
