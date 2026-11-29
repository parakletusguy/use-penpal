import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const ALICE = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
const BOB = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
const PROJECT = "639dd174-2504-4473-8741-8aad43a930e3";

test("research rows are visible only to their owner and verification is a server-only write", async (t) => {
  const pg = new PGlite();
  t.after(() => pg.close());
  // Model the Supabase roles and session helpers while executing the real migration in Postgres.
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    grant usage on schema auth to authenticated;
  `);
  const migration = new URL("../supabase/migrations/20261127215105_first_research_workflow.sql", import.meta.url);
  await pg.exec(await readFile(migration, "utf8"));
  await pg.query("insert into auth.users values ($1), ($2)", [ALICE, BOB]);
  await pg.exec("set role service_role");
  await pg.query(`insert into public.research_projects (id,owner_id,title,pathway,mode,consent_version)
      values ($1,$2,'Example project','undergraduate','proposal','research-discovery-v1')`, [PROJECT, ALICE]);
  const insert = `insert into public.research_sources
    (project_id,owner_id,provider_work_id,source_key,record,verification)
    values ($1,$2,'W123',repeat('a',64),'{}','unresolved')`;
  await pg.query(insert, [PROJECT, ALICE]);
  await assert.rejects(pg.query(insert, [PROJECT, ALICE]), /duplicate/);
  await assert.rejects(pg.query(insert.replace("W123", "W456").replace("repeat('a'", "repeat('b'"), [PROJECT, BOB]), /foreign key/);

  await pg.exec("set role authenticated");
  await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ALICE]);
  assert.equal((await pg.query("select id from public.research_projects")).rows.length, 1);
  assert.equal((await pg.query("select id from public.research_sources")).rows.length, 1);
  await assert.rejects(pg.query("update public.research_sources set verification = 'verified'"), /permission denied/);

  await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [BOB]);
  assert.equal((await pg.query("select id from public.research_projects")).rows.length, 0);
  assert.equal((await pg.query("select id from public.research_sources")).rows.length, 0);
  await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ALICE]);
  await pg.query("select set_config('request.jwt.claims', $1, false)", ['{"is_anonymous":true}']);
  assert.equal((await pg.query("select id from public.research_sources")).rows.length, 0);

  await pg.exec("set role anon");
  await assert.rejects(pg.query("select id from public.research_projects"), /permission denied/);
});
