import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("the RLS migration removes API execute grants and preserves the table-creation hook", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const migration = await readFile(new URL("../supabase/migrations/20261213200607_restrict_rls_event_trigger_execute.sql", import.meta.url), "utf8");
  await db.exec(migration);
  await db.exec(`
    create role anon;
    create role authenticated;
    create role table_creator;
    grant create on schema public to table_creator;
    create function public.rls_auto_enable() returns event_trigger
      language plpgsql security definer set search_path = pg_catalog as $$
    declare
      command record;
    begin
      for command in select * from pg_event_trigger_ddl_commands() where object_type = 'table' and schema_name = 'public' loop
        execute format('alter table %s enable row level security', command.object_identity);
      end loop;
    end
    $$;
    create event trigger ensure_rls on ddl_command_end when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      execute function public.rls_auto_enable();
    grant execute on function public.rls_auto_enable() to anon, authenticated;
  `);

  const executeGrants = () => db.query(`
    select has_function_privilege('anon','public.rls_auto_enable()','execute') as anon,
      has_function_privilege('authenticated','public.rls_auto_enable()','execute') as authenticated,
      has_function_privilege(current_user,'public.rls_auto_enable()','execute') as owner
  `);
  assert.deepEqual((await executeGrants()).rows, [{ anon: true, authenticated: true, owner: true }]);
  await db.exec(migration);
  await db.exec(migration);
  assert.deepEqual((await executeGrants()).rows, [{ anon: false, authenticated: false, owner: true }]);

  await db.exec("set role table_creator; create table public.rls_check (id int); reset role");
  const { rows } = await db.query("select relrowsecurity from pg_class where oid = 'public.rls_check'::regclass");
  assert.deepEqual(rows, [{ relrowsecurity: true }]);
});
