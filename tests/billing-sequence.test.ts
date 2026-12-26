import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

test("billing identity stays server-only and the ledger still records events", async (t) => {
  const db = new PGlite({ extensions: { vector, pg_trgm } });
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;
  `);
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  const fix = "20261221062615_restrict_billing_sequence.sql";
  const migration = await readFile(new URL(fix, migrations), "utf8");
  for (const name of (await readdir(migrations)).sort()) {
    if (name === fix) break;
    await db.exec(await readFile(new URL(name, migrations), "utf8"));
  }

  await db.exec(`
    alter sequence public.research_billing_events_position_seq rename to "Ledger positions";
    grant select on sequence public."Ledger positions" to public;
    grant usage, update on sequence public."Ledger positions" to anon, authenticated;
    grant usage on sequence public."Ledger positions" to service_role;
    create sequence public.unrelated;
    grant usage on sequence public.unrelated to authenticated;
  `);
  const rights = async () => (await db.query(`
    select role_name,
      has_sequence_privilege(role_name, 'public."Ledger positions"', 'SELECT') as can_read,
      has_sequence_privilege(role_name, 'public."Ledger positions"', 'USAGE') as can_use,
      has_sequence_privilege(role_name, 'public."Ledger positions"', 'UPDATE') as can_set
    from (values ('anon'), ('authenticated'), ('service_role')) roles(role_name)
    order by role_name
  `)).rows;
  assert.deepEqual(await rights(), [
    { role_name: "anon", can_read: true, can_use: true, can_set: true },
    { role_name: "authenticated", can_read: true, can_use: true, can_set: true },
    { role_name: "service_role", can_read: true, can_use: true, can_set: false },
  ]);

  await db.exec(migration);
  await db.exec(migration);
  assert.deepEqual(await rights(), [
    { role_name: "anon", can_read: false, can_use: false, can_set: false },
    { role_name: "authenticated", can_read: false, can_use: false, can_set: false },
    { role_name: "service_role", can_read: false, can_use: true, can_set: false },
  ]);
  assert.deepEqual((await db.query(`
    select has_sequence_privilege('authenticated','public.unrelated','USAGE') as kept
  `)).rows, [{ kept: true }]);

  const owner = "bea022b6-e33d-45cb-8d88-da93c7539415";
  await db.query("insert into auth.users values ($1)", [owner]);
  await db.exec("set role service_role");
  await db.query(`
    insert into public.research_billing_subscriptions(owner_id,provider,external_key,currency,amount_minor)
    values ($1,'fixture','test-subscription','NGN',500)
  `, [owner]);
  const record = async () => (await db.query(`
    select public.record_research_billing_event('fixture','test-subscription','charge','paid',
      '2026-12-21 00:00Z','test-payment','NGN',500,'2026-12-21 00:00Z','2027-01-21 00:00Z',null) as outcome
  `)).rows;
  assert.deepEqual(await record(), [{ outcome: "recorded" }]);
  assert.deepEqual(await record(), [{ outcome: "duplicate" }]);
  assert.deepEqual((await db.query("select position::integer from public.research_billing_events")).rows,
    [{ position: 1 }]);

  await db.exec(`
    reset role;
    create role inherited_reader;
    grant inherited_reader to authenticated;
    grant select on sequence public."Ledger positions" to inherited_reader;
  `);
  await assert.rejects(() => db.exec(migration), /Browser roles retain access/);
});
