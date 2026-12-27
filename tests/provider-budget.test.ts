import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

test("Etta reserves provider spending and account usage in the same transaction", async (t) => {
  const db = new PGlite({ extensions: { vector, pg_trgm } });
  t.after(() => db.close());
  await db.exec("create schema auth; create table auth.users (id uuid primary key);");
  await db.exec(await readFile(new URL("./fixtures/supabase-auth/postgrest.sql", import.meta.url), "utf8"));
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(migrations)).sort()) await db.exec(await readFile(new URL(name, migrations), "utf8"));

  const readiness = async () => (await db.query<{ flags: { etta: boolean; checkout: boolean } }>(
    "select public.read_research_provider_readiness() as flags")).rows[0].flags;
  await db.exec("begin; set local role service_role");
  assert.deepEqual(await readiness(), { etta: true, checkout: true });
  await db.exec("rollback");
  const prerequisites = [
    ["revoke execute on function public.settle_etta_provider_usage(uuid,uuid,text,integer,text,bigint) from service_role", { etta: false, checkout: true }],
    ["revoke execute on function public.bind_research_test_checkout(uuid,text,text,integer,uuid) from service_role", { etta: true, checkout: false }],
    ["revoke update(actual_micros) on penpal_internal.etta_provider_holds from service_role", { etta: false, checkout: true }],
    ["revoke execute on function public.settle_research_model_usage(uuid,uuid,text,integer) from service_role", { etta: false, checkout: true }],
    ["grant select(amount_minor) on public.research_billing_events to authenticated", { etta: false, checkout: false }],
    ["revoke execute on function penpal_internal.research_billing_payments(uuid,timestamptz) from service_role", { etta: false, checkout: false }],
    ["revoke select on public.research_pilot_enrollments from service_role", { etta: true, checkout: false }],
    ["revoke usage on schema penpal_internal from service_role", { etta: false, checkout: false }],
  ] as const;
  for (const [change, expected] of prerequisites) {
    await db.exec(`begin; ${change}; set local role service_role`);
    try {
      assert.deepEqual(await readiness(), expected, change);
    } finally {
      await db.exec("rollback");
    }
  }

  const account = async () => {
    const owner = randomUUID();
    await db.exec("reset role");
    await db.query("insert into auth.users values ($1)", [owner]);
    await db.exec("set role service_role");
    return owner;
  };
  const request = (owner: string, project: string, hold = 50) => ({
    owner, id: randomUUID(), model: "gpt-6.1-terra", task: "claim-check", units: 100,
    project, limit: 100, hold, alerts: [50, 80, 95] as (number | null)[],
  });
  type Request = ReturnType<typeof request>;
  type Result = { status: string; alerts: number[] };
  const reserve = async (r: Request) => (await db.query<{ result: Result }>(
    "select public.reserve_etta_provider_usage($1,$2,$3,$4,$5,$6,$7,$8,$9) as result",
    [r.owner,r.id,r.model,r.task,r.units,r.project,r.limit,r.hold,r.alerts])).rows[0].result;
  const settle = async (r: Request, outcome: string, units: number | null, actual: number | null) =>
    (await db.query<{ result: boolean }>("select public.settle_etta_provider_usage($1,$2,$3,$4,$5,$6) as result",
      [r.owner,r.id,outcome,units,r.project,actual])).rows[0].result;
  const usage = async (owner: string) => (await db.query<{
    account: { month: { reported: number; reserved: number; unconfirmed: number }; evidenceAttempts: number };
  }>("select public.read_research_account_usage($1) as account", [owner])).rows[0].account;
  const totals = async (project: string) => (await db.query<{ total: number }>(
    "select used_micros::integer as total from penpal_internal.etta_provider_months where project=$1 order by month_start",
    [project])).rows.map(row => row.total);
  const denied = { status: "provider-limited", alerts: [] };
  const invalid = { status: "invalid", alerts: [] };

  await t.test("browser roles cannot inspect or mutate spending", async () => {
    const r = request(await account(), "roles");
    assert.deepEqual((await db.query(`
      select current_user as active_role, count(*)::integer as protected_tables from pg_class
      where oid in ('penpal_internal.etta_provider_months'::regclass,'penpal_internal.etta_provider_holds'::regclass)
        and relrowsecurity`)).rows, [{ active_role: "service_role", protected_tables: 2 }]);
    assert.deepEqual((await db.query(`
      select count(*)::integer as invokers from pg_proc
      where pronamespace='public'::regnamespace and not prosecdef
        and proname in ('reserve_etta_provider_usage','settle_etta_provider_usage')`)).rows, [{ invokers: 2 }]);
    for (const role of ["anon", "authenticated"]) {
      await db.exec("set role " + role);
      await assert.rejects(() => reserve(r), /permission denied/);
      await assert.rejects(() => settle(r, "rejected", 0, 0), /permission denied/);
      await assert.rejects(() => totals(r.project), /permission denied/);
      await assert.rejects(() => db.query("select * from penpal_internal.etta_provider_holds"), /permission denied/);
    }
    await db.exec("set role service_role");
    await assert.rejects(() => db.query("delete from penpal_internal.etta_provider_holds"), /permission denied/);
    await assert.rejects(() => db.query("update penpal_internal.etta_provider_holds set hold_micros=1"), /permission denied/);
    // A token reservation by itself is never a provider hold.
    await db.query("select public.reserve_research_model_usage($1,$2,$3,$4,$5)", [r.owner,r.id,r.model,r.task,r.units]);
    assert.equal(await settle(r, "rejected", 0, 0), false);
    assert.equal((await usage(r.owner)).month.reserved, r.units);
  });

  await t.test("invalid configuration, unknown accounts and over-limit requests consume no quota", async () => {
    const r = request(await account(), "CI-test_1");
    for (const change of [
      { owner: randomUUID() }, { model: "unplanned" }, { task: "evidence-search" }, { units: 0 },
      { project: "" }, { project: "test-project " }, { project: "x".repeat(101) }, { project: "€" },
      { limit: 0 }, { limit: 1_000_000_000_001 }, { hold: 0 }, { hold: -1 },
      { alerts: [] }, { alerts: [0] }, { alerts: [100] }, { alerts: [10, null] }, { alerts: [10, 10] },
      { alerts: [90, 5] }, { alerts: [1,2,3,4,5,6,7,8,9,10,11] },
    ]) assert.deepEqual(await reserve({ ...r, ...change }), invalid);
    assert.deepEqual(await reserve({ ...r, hold: 101 }), denied);
    assert.deepEqual(await reserve({ ...r, units: 300001 }), { status: "limited", alerts: [] });
    assert.deepEqual(await totals(r.project), []);
    assert.equal((await usage(r.owner)).evidenceAttempts, 0);
    assert.deepEqual(await reserve(r), { status: "reserved", alerts: [50] });
    assert.deepEqual(await reserve(request(r.owner, r.project)), { status: "limited", alerts: [] });
    assert.deepEqual(await totals(r.project), [50]);
    assert.equal((await usage(r.owner)).month.reserved, 100);
  });

  await t.test("owners share the last balance, alerts do not repeat, and cancelled holds release once", async () => {
    const first = request(await account(), "lab", 80);
    const second = request(await account(), first.project, 21);
    assert.deepEqual(await reserve(first), { status: "reserved", alerts: [50, 80] });
    assert.deepEqual(await reserve(first), invalid);
    assert.deepEqual(await reserve({ ...first, owner: second.owner, project: "another" }), invalid);
    assert.deepEqual(await reserve(second), denied);
    assert.equal((await usage(second.owner)).evidenceAttempts, 0);
    assert.equal(await settle({ ...first, owner: second.owner }, "rejected", 0, 0), false);
    assert.equal(await settle({ ...first, project: "another" }, "rejected", 0, 0), false);
    assert.equal(await settle(first, "rejected", 0, 1), false);
    assert.equal(await settle(first, "reported", 1, -1), false);
    assert.equal(await settle(first, "unconfirmed", null, 0), false);
    assert.deepEqual(await totals(first.project), [80]);
    assert.equal(await settle(first, "rejected", 0, 0), true);
    assert.equal(await settle(first, "rejected", 0, 0), true);
    assert.equal(await settle(first, "reported", 1, 1), false);
    assert.deepEqual(await totals(first.project), [0]);
    assert.equal((await usage(first.owner)).month.reserved, 0);
    assert.deepEqual(await reserve({ ...second, hold: 100 }), { status: "reserved", alerts: [95] });
    assert.equal(await settle(second, "reported", 20, 60), true);
    assert.equal(await settle(second, "reported", 20, 60), true);
    assert.equal(await settle(second, "reported", 21, 60), false);
    assert.equal(await settle(second, "reported", 20, 30), false);
    assert.deepEqual(await totals(first.project), [60]);
    assert.equal((await usage(second.owner)).month.reported, 20);
  });

  await t.test("unknown charges stay held, even after account removal or a duplicate dispatch", async () => {
    const pending = request(await account(), "no-reset");
    const unpriced = request(await account(), pending.project);
    const other = request(await account(), pending.project, 1);
    assert.equal((await reserve(pending)).status, "reserved");
    assert.equal((await reserve(unpriced)).status, "reserved");
    assert.equal(await settle(pending, "unconfirmed", null, null), true);
    assert.equal(await settle(pending, "unconfirmed", null, null), true);
    assert.equal((await usage(pending.owner)).month.unconfirmed, 100);
    assert.equal(await settle(unpriced, "reported", 17, 0), false);
    assert.equal(await settle(unpriced, "reported", 17, null), true);
    assert.equal(await settle(unpriced, "reported", 17, 1), false);
    assert.equal((await usage(unpriced.owner)).month.reported, 17);
    await db.exec("reset role");
    await db.query("delete from auth.users where id=$1", [pending.owner]);
    await db.exec("set role service_role");
    assert.deepEqual(await totals(pending.project), [100]);
    assert.deepEqual(await reserve({ ...other, id: pending.id }), invalid);
    assert.deepEqual(await reserve(other), denied);
    assert.equal(await settle(pending, "rejected", 0, 0), false);
    assert.deepEqual(await reserve({ ...other, project: "separate-project" }), { status: "reserved", alerts: [] });
  });

  await t.test("actual overruns block subsequent requests", async () => {
    const r = request(await account(), "overrun", 90);
    assert.equal((await reserve(r)).status, "reserved");
    assert.equal(await settle(r, "reported", 120, 115), true);
    assert.deepEqual(await totals(r.project), [115]);
    assert.deepEqual(await reserve(request(await account(), r.project, 1)), denied);
  });

  await t.test("late settlement adjusts the original UTC month only", async () => {
    const r = request(await account(), "rollover");
    await db.exec("set time zone 'Pacific/Kiritimati'");
    assert.deepEqual(await reserve(r), { status: "reserved", alerts: [50] });
    const period = (await db.query<{ utc: boolean }>(`
      select month_start = date_trunc('month', clock_timestamp() at time zone 'UTC')::date as utc
      from penpal_internal.etta_provider_holds where id=$1`, [r.id])).rows[0];
    assert.equal(period.utc, true);
    // Move only the synthetic provider month into the past, leaving the original account linkage intact.
    await db.exec(`
      reset role;
      insert into penpal_internal.etta_provider_months
        select project, month_start - interval '1 month', used_micros, alerted_micros
        from penpal_internal.etta_provider_months where project='rollover';
      update penpal_internal.etta_provider_holds set month_start=month_start-interval '1 month' where project='rollover';
      delete from penpal_internal.etta_provider_months where project='rollover'
        and month_start = date_trunc('month', clock_timestamp() at time zone 'UTC')::date;
      set role service_role;
    `);
    assert.deepEqual(await reserve(request(await account(), r.project, 100)),
      { status: "reserved", alerts: [50, 80, 95] });
    assert.equal(await settle(r, "reported", 10, 8), true);
    assert.deepEqual(await totals(r.project), [8, 100]);
  });
});
