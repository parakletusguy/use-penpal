import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { outlineOf, startManuscript } from "../lib/outline.ts";
import { chaptersToReview, pendingProfileReviews, researchProfileSchema, startingProfile, type ResearchProfile } from "../lib/research-profile.ts";

const owner = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
const other = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
const project = "639dd174-2504-4473-8741-8aad43a930e3";
const operation = (no: number) => "10000000-0000-4000-8000-" + String(no).padStart(12, "0");

test("profile values represent user-recorded facts and chapter links use stable IDs", () => {
  const profile = startingProfile("Rural financial inclusion");
  assert.equal(profile.dataStage, "unknown");
  assert.deepEqual(profile.hypotheses, []);
  assert.equal(researchProfileSchema.safeParse({ ...profile, hypotheses: [""] }).success, false);
  const outline = outlineOf(startManuscript("doctoral", "completed", "monograph"));
  const impacted = chaptersToReview(outline, ["variables"]).map(({ id }) => id);
  assert.ok(impacted.includes("methods"));
  assert.ok(impacted.includes("results"));
  assert.ok(!impacted.includes("references"));
  assert.deepEqual(chaptersToReview(outline, ["documentRules"]), outline);
  const receipts = [
    { area: "manuscript" as const, changed_version: 4, reviewed_version: 4, changed_fields: ["topic" as const], reviewed_at: "2026-12-04T00:00:00Z" },
    { area: "analysis" as const, changed_version: 3, reviewed_version: 2, changed_fields: ["variables" as const], reviewed_at: "2026-12-04T00:00:00Z" },
  ];
  assert.deepEqual(pendingProfileReviews(receipts).map(({ area }) => area), ["analysis"]);
});

test("profile revisions are owner-scoped, idempotent and flag only affected areas", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    grant usage on schema auth to authenticated;
  `);
  for (const name of ["20261127215105_first_research_workflow.sql", "20261204072829_research_profile_revisions.sql"]) {
    await db.exec(await readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8"));
  }
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  const initial = startingProfile("Title from the project");
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version)
    values ($1,$2,$3,'doctoral','completed','research-discovery-v1')`, [project, owner, initial.topic]);
  const save = async (id: string, version: number, op: number, profile: ResearchProfile) =>
    (await db.query<{ result: unknown }>("select public.commit_research_profile($1,$2,$3,$4,$5) as result",
      [id, project, version, operation(op), profile])).rows[0].result;

  await db.exec("set role service_role");
  assert.deepEqual(await save(other, 0, 1, initial), { status: "not-found" });
  assert.deepEqual(await save(owner, 0, 1, initial), { status: "saved", version: 0 });
  const framed = { ...initial, topic: "Credit access", questions: ["Who can access credit?"] };
  assert.deepEqual(await save(owner, 0, 1, framed), { status: "saved", version: 1 });
  assert.deepEqual(await save(owner, 0, 1, framed), { status: "saved", version: 1 });
  assert.deepEqual(await save(owner, 0, 2, initial), { status: "conflict" });
  const receipts = "select area,changed_version,changed_fields,reviewed_version from public.research_profile_reviews order by area";
  assert.deepEqual((await db.query(receipts)).rows,
    [{ area: "analysis", changed_version: 1, changed_fields: ["questions"], reviewed_version: null },
      { area: "citations", changed_version: 1, changed_fields: ["questions", "topic"], reviewed_version: null },
      { area: "manuscript", changed_version: 1, changed_fields: ["questions", "topic"], reviewed_version: null }]);
  const acknowledge = `update public.research_profile_reviews set reviewed_version=$4,reviewed_at=now()
    where project_id=$1 and owner_id=$2 and area=$3 and changed_version=$4 returning reviewed_version`;
  assert.deepEqual((await db.query(acknowledge, [project, owner, "citations", 1])).rows, [{ reviewed_version: 1 }]);
  const analysis = { ...framed, variables: ["Household income"], dataStage: "collected" as const };
  assert.deepEqual(await save(owner, 1, 2, analysis), { status: "saved", version: 2 });
  assert.deepEqual((await db.query(acknowledge, [project, owner, "analysis", 1])).rows, []);
  assert.deepEqual((await db.query(receipts)).rows,
    [{ area: "analysis", changed_version: 2, changed_fields: ["dataStage", "questions", "variables"], reviewed_version: null },
      { area: "citations", changed_version: 1, changed_fields: ["questions", "topic"], reviewed_version: 1 },
      { area: "manuscript", changed_version: 2, changed_fields: ["dataStage", "questions", "topic", "variables"], reviewed_version: null }]);
  assert.deepEqual(await save(owner, 2, 3, { ...analysis, documentRules: "Use the program’s title page." }), { status: "saved", version: 3 });
  assert.deepEqual((await db.query("select changed_fields,changed_version,reviewed_version from public.research_profile_reviews where area='citations'")).rows,
    [{ changed_fields: ["documentRules"], changed_version: 3, reviewed_version: 1 }]);

  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.deepEqual((await db.query("select version from public.research_profile_revisions")).rows, []);
  assert.deepEqual((await db.query(receipts)).rows, []);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.equal((await db.query("select version from public.research_profile_revisions")).rows.length, 4);
  await assert.rejects(save(owner, 3, 4, analysis), /permission denied/);
  await assert.rejects(db.query(acknowledge, [project, owner, "citations", 3]), /permission denied/);
});
