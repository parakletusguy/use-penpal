import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";

test("pilot reports count only consenting cohort participants and enforce observation windows", async (t) => {
  const db = new PGlite({ extensions: { pg_trgm, vector } });
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;`);
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(migrations)).sort()) await db.exec(await readFile(new URL(name, migrations), "utf8"));

  const id = (n: number) => "b4d69334-cf26-4630-bf79-" + String(n).padStart(12, "0");
  const [alice, bob, carol, february, uninvited] = [1, 2, 3, 4, 5].map(id);
  const [aliceProject, bobOld, bobNew, carolProject, februaryProject] = [6, 7, 8, 9, 10].map(id);
  const now = Date.now();
  const day = (offset: number) => new Date(now + offset * 86_400_000).toISOString();
  await db.query("insert into auth.users select unnest($1::uuid[])", [[alice,bob,carol,february,uninvited]]);
  const january = "trca-january";
  for (const [owner, cohort, joined] of [
    [alice,january,day(-23)], [bob,january,day(-9)], [carol,january,null], [february,"trca-february",day(-22)],
  ]) {
    await db.query(`insert into public.research_pilot_enrollments
      (owner_id,cohort,opens_at,closes_at,consented_at,consent_version)
      values ($1,$2,$3,$4,$5::timestamptz,case when $5::timestamptz is not null then 'trca-pilot-v1' end)`, [owner,cohort,day(-30),day(10),joined]);
  }

  const addProject = (project: string, owner: string, created: string) => db.query(`insert into public.research_projects
    (id,owner_id,title,pathway,mode,consent_version,created_at)
    values($1,$2,'Example study','paper','proposal','research-discovery-v1',$3)`, [project,owner,created]);
  const addSource = (source: string, project: string, owner: string, created: string) => db.query(`insert into public.research_sources
    (id,project_id,owner_id,source_key,provider_work_id,record,verification,created_at)
    values($1,$2,$3,repeat('a',64),'W111','{"workId":"W111"}','unresolved',$4)`, [source,project,owner,created]);
  const search = (job: string, project: string, owner: string, when: string, results = "[{}]") => db.query(`insert into public.research_discovery_jobs
    (id,project_id,owner_id,input,results,status,expires_at,created_at,updated_at)
    values($1,$2,$3,'{"query":"Private research terms"}',$4,'succeeded',$5,$6,$6)`, [job,project,owner,results,day(20),when]);

  await addProject(aliceProject,alice,day(-22));
  await addProject(bobOld,bob,day(-10));
  await addProject(bobNew,bob,day(-8));
  await addProject(carolProject,carol,day(-2));
  await addProject(februaryProject,february,day(-21));
  await addSource(id(11),aliceProject,alice,day(-21));
  await addSource(id(12),bobOld,bob,day(-8));
  await addSource(id(13),februaryProject,february,day(-20));
  await search(id(14),aliceProject,alice,day(-20));
  await search(id(15),aliceProject,alice,day(-18));
  await search(id(16),bobOld,bob,day(-8));
  await search(id(17),bobNew,bob,day(-7),"[]");
  await search(id(18),carolProject,carol,day(-1));
  await search(id(19),februaryProject,february,day(-20));
  await db.query(`insert into public.research_source_texts
    (id,source_id,project_id,owner_id,kind,locator,body,origin,rights_basis,attestation,created_at)
    values($1,$2,$3,$4,'excerpt','Page 1','Private project extract','pasted','owner','source-text-v1',$5)`,
    [id(20),id(11),aliceProject,alice,day(-18)]);
  await db.query("insert into public.research_model_reservations values($1,$2,$3,'gpt-6.1-terra','claim-check',120)", [id(21),alice,day(-17)]);
  await db.query(`insert into public.research_model_settlements (owner_id,reservation_id,settled_at,outcome,actual_units)
    values($1,$2,$3,'reported',100)`,[alice,id(21),day(-17)]);

  const update = async (owner: string, action: string, version: string | null = null, rating: number | null = null) =>
    (await db.query<{ status: string }>("select public.update_research_pilot($1,$2,$3,$4) as status",[owner,action,version,rating])).rows[0].status;
  const read = async (owner: string) => (await db.query<{ result: { status: string; canRate: boolean; rating: number | null } | null }>(
    "select public.read_research_pilot($1) as result",[owner])).rows[0].result;
  const report = async (cohort: string | null = january) => (await db.query<{ summary: Record<string, unknown> }>(
    "select public.summarize_research_pilot($1, null) as summary",[cohort])).rows[0].summary;

  await db.exec("set role authenticated");
  await assert.rejects(() => read(alice), /permission denied/);
  await assert.rejects(() => update(alice,"withdraw"), /permission denied/);
  await assert.rejects(report, /permission denied/);
  await db.exec("set role service_role");
  assert.equal(await read(uninvited), null);
  assert.equal(await update(uninvited,"join","trca-pilot-v1"), "not-invited");
  assert.equal(await update(carol,"join","old-notice"), "unavailable");
  assert.equal((await read(carol))?.status, "invited");
  assert.equal(await update(carol,"join","trca-pilot-v1"), "saved");
  const { rows: [firstConsent] } = await db.query("select consented_at from public.research_pilot_enrollments where owner_id=$1",[carol]);
  assert.equal(await update(carol,"join","trca-pilot-v1"), "saved");
  const { rows: [lastConsent] } = await db.query("select consented_at from public.research_pilot_enrollments where owner_id=$1",[carol]);
  assert.deepEqual(firstConsent,lastConsent);
  assert.equal((await read(carol))?.canRate, false);
  assert.equal(await update(carol,"rate",null,5), "unavailable");
  await search(id(22),carolProject,carol,new Date().toISOString());
  assert.equal((await read(carol))?.canRate, true);
  assert.equal(await update(carol,"rate",null,4), "saved");
  assert.equal(await update(alice,"rate",null,5), "saved");

  const summary = await report();
  assert.equal(summary.consented,3);
  assert.deepEqual(summary.sevenDayActivation,{ eligible:2, activated:1 });
  assert.deepEqual(summary.evidenceUse,{ literatureProjects:3, withSavedEvidence:1 });
  assert.deepEqual(summary.fourteenDayReturn,{ eligible:1, returned:1 });
  assert.deepEqual(summary.satisfaction,{ responses:2, ratedFourOrFive:2 });
  assert.equal(summary.successfulLiteratureTasks,4);
  assert.equal(summary.reportedModelTokens,100);
  assert.doesNotMatch(JSON.stringify(summary), /Private|b4d69334/);
  assert.deepEqual((await report(null)).sevenDayActivation,{ eligible:3, activated:2 });

  assert.equal(await update(alice,"withdraw"), "saved");
  assert.equal(await update(alice,"withdraw"), "saved");
  assert.deepEqual(await update(alice,"join","trca-pilot-v1"), "unavailable");
  const status = await read(alice);
  assert.equal(status?.status, "withdrawn");
  assert.equal(status?.rating, null);
  const afterWithdrawal = await report();
  assert.equal(afterWithdrawal.consented,2);
  assert.deepEqual(afterWithdrawal.sevenDayActivation,{ eligible:1, activated:0 });
  assert.deepEqual(afterWithdrawal.satisfaction,{ responses:1, ratedFourOrFive:1 });
  assert.equal(afterWithdrawal.reportedModelTokens,0);
  const { rows: [ownedExport] } = await db.query<{ result: { data: { account: { privacy: { pilotParticipation: { rating: number; withdrawn_at: string | null } } } } } }>(
    "select public.read_research_privacy_snapshot($1,null) as result",[carol]);
  assert.equal(ownedExport.result.data.account.privacy.pilotParticipation.rating,4);
  assert.equal(ownedExport.result.data.account.privacy.pilotParticipation.withdrawn_at,null);
});
