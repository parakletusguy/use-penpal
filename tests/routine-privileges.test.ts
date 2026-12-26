import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";

test("public routines deny anonymous callers and expose only approved search functions to signed-in users", async (t) => {
  const db = new PGlite({ extensions: { pg_trgm, vector } });
  t.after(() => db.close());
  // Reproduce the benchmark creator's direct defaults as well as PostgreSQL's implicit PUBLIC grant.
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `);
  const exposed = async () => (await db.query<{ signature: string; anon: boolean; signed_in: boolean; elevated: boolean }>(`
    select p.oid::regprocedure::text as signature,
      has_function_privilege('anon',p.oid,'execute') as anon,
      has_function_privilege('authenticated',p.oid,'execute') as signed_in,
      p.prosecdef as elevated
    from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind in ('f','p')
      and not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
      and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))
    order by signature
  `)).rows;
  await db.exec("create function public.grant_probe() returns integer language sql as $$ select 1 $$");
  assert.deepEqual(await exposed(), [{ signature: "grant_probe()", anon: true, signed_in: true, elevated: false }]);
  await db.exec("drop function public.grant_probe()");
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const file of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(file, migrations), "utf8"));
  }
  await db.exec("set search_path = public, extensions");
  const approved = [
    "find_research_evidence(uuid,text,uuid)",
    "find_research_evidence_by_meaning(uuid,text,vector)",
    "find_research_project_records(uuid,text,text)",
  ];
  assert.deepEqual(await exposed(), approved.map(signature => ({ signature, anon: false, signed_in: true, elevated: false })));
});
