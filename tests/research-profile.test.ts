import assert from "node:assert/strict";
import { emptyDetails, savedDetails } from "../lib/project-details.ts";
import { projectInput } from "../lib/workflow.ts";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { outlineOf, startManuscript } from "../lib/outline.ts";
import { chaptersToReview, pendingProfileReviews, profileWithCitedRules, researchProfileSchema, startingProfile,
  type CitedRule, type ResearchProfile } from "../lib/research-profile.ts";

const owner = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
const other = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
const project = "639dd174-2504-4473-8741-8aad43a930e3";
const operation = (no: number) => "10000000-0000-4000-8000-" + String(no).padStart(12, "0");
const guide = operation(100);
const rule: CitedRule = { id: operation(200), sourceId: guide, requirement: "Explain eligibility criteria.", locator: "Page 8", chapterId: "methods" };

test("project details stay optional, validate calendar dates and survive older profile editors", () => {
  const projectForm = { id: project, title: "Study title", pathway: "paper", mode: "proposal", consent: "on" };
  const initial = startingProfile(projectForm.title);
  assert.deepEqual(savedDetails(projectInput.parse(projectForm)), {});
  const form = projectInput.parse({ ...projectForm, degree: " MSc ", discipline: "Education", institution: "Example",
    language: "English", targetDate: "2028-02-29", topic: " Class sizes " });
  assert.equal(form.topic, "Class sizes");
  const saved = { ...initial, ...savedDetails(form) };
  assert.equal(saved.degree, "MSc");
  assert.deepEqual(profileWithCitedRules(initial, saved), saved);
  assert.deepEqual(profileWithCitedRules({ ...initial, ...emptyDetails }, initial), initial);
  assert.deepEqual(profileWithCitedRules({ ...saved, targetDate: "" }, saved), { ...saved, targetDate: "" });
  for (const invalid of [{ targetDate: "2027-02-29" }, { targetDate: "0000-12-31" }, { language: "x".repeat(81) },
    { institution: "Example\u0000University" }, { discipline: "a\nb" }]) {
    assert.equal(projectInput.safeParse({ ...projectForm, ...invalid }).success, false);
    assert.equal(researchProfileSchema.safeParse({ ...initial, ...invalid }).success, false);
  }
});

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

test("legacy profile updates preserve cited rules and explicit removal stays versioned", () => {
  const initial = startingProfile("A profile");
  const withRules = { ...initial, citedRules: [rule] };
  assert.deepEqual(profileWithCitedRules({ ...initial, citedRules: [] }, initial), initial);
  assert.deepEqual(profileWithCitedRules(initial, withRules), withRules);
  assert.deepEqual(profileWithCitedRules({ ...initial, citedRules: [] }, withRules), { ...initial, citedRules: [] });
  assert.equal(researchProfileSchema.safeParse({ ...initial, citedRules: [rule, rule] }).success, false);
  assert.equal(researchProfileSchema.safeParse({ ...initial, citedRules: [{ ...rule, locator: " " }] }).success, false);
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
  for (const name of ["20261127223611_first_research_workflow.sql", "20261203014111_project_citation_style.sql",
    "20261204062251_research_project_revisions.sql", "20261204064024_research_manuscript_imports.sql",
    "20261204072829_research_profile_revisions.sql", "20261204075134_research_document_rule_sources.sql",
    "20261217193200_project_starting_profile.sql"]) {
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

  const manuscript = operation(101);
  const journal = operation(102);
  const foreignGuide = operation(103);
  const foreignProject = operation(300);
  await db.exec("reset role");
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version)
    values ($1,$2,'Another project','doctoral','completed','research-discovery-v1')`, [foreignProject, other]);
  await db.exec("set role service_role");
  const archive = (id: string, ownerId: string, projectId: string, purpose: string) => db.query(
    `insert into public.research_manuscript_imports(id,project_id,owner_id,purpose,file_name,format,size_bytes,sha256,original,state,sections)
      values ($1,$2,$3,$4,'Guide.txt','txt',1,repeat('a',64),decode('78','hex'),'ready','[{"heading":"Scope","paragraphs":["x"]}]')`,
    [id, projectId, ownerId, purpose]);
  await archive(guide, owner, project, "programme-guide");
  await archive(manuscript, owner, project, "manuscript");
  await archive(journal, owner, project, "journal-instructions");
  await archive(foreignGuide, other, foreignProject, "programme-guide");
  await assert.rejects(archive(operation(104), owner, project, "programme-guide"), { code: "23505" });
  const rulesProfile = { ...analysis, documentRules: "Use the program’s title page.", citedRules: [rule] };
  assert.deepEqual((await db.query(acknowledge, [project, owner, "citations", 3])).rows, [{ reviewed_version: 3 }]);
  for (const sourceId of [manuscript, foreignGuide]) {
    await assert.rejects(save(owner, 3, 4, { ...rulesProfile, citedRules: [{ ...rule, sourceId }] }), { code: "23503" });
  }
  assert.deepEqual(await save(owner, 3, 4, rulesProfile), { status: "saved", version: 4 });
  assert.deepEqual(await save(owner, 4, 5, {
    ...rulesProfile, citedRules: [{ ...rule, sourceId: journal, locator: "Section 2.3" }],
  }), { status: "saved", version: 5 });
  const savedRules = await db.query(`select version, profile->'citedRules'->0->>'locator' as locator
    from public.research_profile_revisions where version >= 4 order by version`);
  assert.deepEqual(savedRules.rows, [{ version: 4, locator: "Page 8" }, { version: 5, locator: "Section 2.3" }]);
  const flags = (await db.query<{ area: string; changed_version: number; changed_fields: string[] }>(receipts)).rows;
  assert.deepEqual(flags.filter(({ changed_version }) => changed_version === 5).map(({ area }) => area), ["citations", "manuscript"]);
  assert.deepEqual(flags.find(({ area }) => area === "citations")?.changed_fields, ["citedRules"]);
  const draft = startManuscript("doctoral", "completed");
  await assert.rejects(db.query("select public.apply_research_manuscript_import($1,$2,$3,0,$4,$5,$6)", [
    owner, project, guide, operation(6), draft, JSON.stringify([{ kind: "existing", sectionId: "methods" }]),
  ]), { code: "23514" });
  assert.deepEqual((await db.query("select version from public.research_project_revisions where project_id=$1", [project])).rows, []);
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await db.query("select purpose from public.research_manuscript_imports order by purpose")).rows,
    [{ purpose: "journal-instructions" }, { purpose: "manuscript" }, { purpose: "programme-guide" }]);
  await assert.rejects(db.query("select original from public.research_manuscript_imports"), /permission denied/);
  await db.exec("reset role");
  const createWithProfile = (profile: unknown) => db.query(
    "select public.create_research_project_with_profile($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [owner, operation(750), "New study", "masters", "proposal", "apa", "research-discovery-v1",
      startManuscript("masters", "proposal"), profile]);
  const setup = { ...startingProfile("Class sizes"), degree: "MSc", targetDate: "2027-02-28" };
  await db.exec("set role anon");
  await assert.rejects(createWithProfile(setup), { code: "42501" });
  await db.exec("reset role; set role authenticated");
  await assert.rejects(createWithProfile(setup), { code: "42501" });
  await db.exec("reset role; set role service_role");
  await assert.rejects(createWithProfile(null), { code: "23502" });
  const projectSetup = "select profile from public.research_profile_revisions where project_id=$1 and version=0";
  const setupId = [operation(750)];
  assert.deepEqual((await db.query("select id from public.research_projects where id=$1", setupId)).rows, []);
  await createWithProfile(setup);
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.deepEqual((await db.query(projectSetup, setupId)).rows, []);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await db.query(projectSetup, setupId)).rows, [{ profile: setup }]);
});
