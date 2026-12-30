import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Draft } from "../lib/workflow.ts";
import { compareRevisionLines, compareRevisions, isRedundantAutosave, type DraftRevision, type LocalDraft } from "../lib/revision-model.ts";

const owner = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
const other = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
const project = "639dd174-2504-4473-8741-8aad43a930e3";
const legacyProject = "fd0e849b-44bb-4afb-9068-5f8c49b2d797";
const orphan = "71f69eab-3ef9-41d9-b3ed-d451e4eb30c2";
const operation = (id: number) => "10000000-0000-4000-8000-" + String(id).padStart(12, "0");
const draft = (text: string, citations = 0): Draft => ({ type: "doc", content: [
  { type: "sectionHeading", attrs: { id: "literature", title: "Evidence review", level: 1 } },
  { type: "paragraph", content: [
    { type: "text", text }, ...Array.from({ length: citations }, () => ({ type: "citation" as const, attrs: { sourceId: orphan } })),
  ] },
] });

test("autosave skips only unchanged, confirmed drafts including citation and list attributes", () => {
  const original = draft("Original words", 1);
  const saved = { version: 7, citationStyle: "apa" as const, document: original };
  const local: LocalDraft = { baseVersion: 7, citationStyle: "apa", document: original, pending: null };
  assert.equal(isRedundantAutosave(saved, local), true);
  const reordered = structuredClone(original);
  reordered.content[1] = { attrs: { listKind: null }, type: "paragraph", content: [
    { text: "Original words", type: "text" }, { attrs: { sourceId: orphan }, type: "citation" },
  ] };
  assert.equal(isRedundantAutosave(saved, { ...local, document: reordered }), true);
  reordered.content[1].attrs = { listKind: "number" };
  assert.equal(isRedundantAutosave(saved, { ...local, document: reordered }), false);
  assert.equal(isRedundantAutosave(saved, { ...local, document: draft("Original words") }), false);
  assert.equal(isRedundantAutosave(saved, { ...local, document: draft("New words", 1) }), false);
  assert.equal(isRedundantAutosave(saved, { ...local, citationStyle: "harvard1" }), false);
  assert.equal(isRedundantAutosave(saved, { ...local, baseVersion: 6 }), false);
  assert.equal(isRedundantAutosave(saved, { ...local, pending: {
    ...saved, document: draft("Unconfirmed edit"), operationId: operation(1), origin: "autosave",
  } }), false);
});

test("revision comparison preserves repeated and reordered lines", () => {
  const { added, removed } = compareRevisionLines(["Heading", "A", "A", "B"], ["Heading", "B", "A", "New"]);
  assert.deepEqual([...removed], [1, 2]);
  assert.deepEqual([...added], [2, 3]);
});

const citationHistory = [orphan, other].map((id, order) => ({
  id, inline: "(Singh, 2020)", title: order ? "Delta study" : "Lake study",
  bibliography: "Singh, P. (2020).", status: "verified" as const, yearGroup: { id: "singh", order, date: "2020" },
}));
const catalog = { apa: citationHistory, harvard1: citationHistory };
function revision(...parts: (string | { id: string })[]): DraftRevision {
  return {
    version: 1, origin: "manual", restored_from: null, created_at: "2026-12-30T09:00:00Z", citation_style: "apa",
    document: { type: "doc", content: [{ type: "paragraph", content: parts.map(part => typeof part === "string"
      ? { type: "text", text: part } : { type: "citation", attrs: { sourceId: part.id } }) }] },
  };
}

test("revision history distinguishes different sources with identical rendered citations before restoring", () => {
  const before = revision("See ", citationHistory[0]);
  const after = revision("See ", citationHistory[1]);
  const diff = compareRevisions(before, after, catalog);
  assert.deepEqual([...diff.removed], [0]);
  assert.deepEqual([...diff.added], [0]);
  assert.deepEqual(diff.oldLines, ["See (Singh, 2020) [Source 1 · Lake study]"]);
  assert.deepEqual(diff.latestLines, ["See (Singh, 2020) [Source 2 · Delta study]"]);
  const same = compareRevisions(before, before, catalog);
  assert.deepEqual(same.oldLines, ["See (Singh, 2020)"]);
  assert.equal(same.added.size + same.removed.size, 0);
  const unresolved = compareRevisions(before, after, { apa: [], harvard1: [] });
  assert.deepEqual(unresolved.oldLines, ["See [Unresolved citation] [Source 1]"]);
  assert.deepEqual(unresolved.latestLines, ["See [Unresolved citation] [Source 2]"]);
});

test("revision history distinguishes a linked citation from the same label typed into the paragraph", () => {
  const label = "(Singh, 2020)";
  const linked = citationHistory[0];
  const before = revision(linked, " and " + label);
  const after = revision(label + " and ", linked);
  const diff = compareRevisions(before, after, catalog);
  assert.deepEqual(diff.oldLines, [label + " [Source 1 · Lake study] and " + label]);
  assert.deepEqual(diff.latestLines, [label + " and " + label + " [Source 1 · Lake study]"]);
  const typed = compareRevisions(before, revision(label + " and " + label), catalog);
  assert.equal(typed.removed.size, 1);
  assert.deepEqual(typed.latestLines, [label + " and " + label]);
  const otherText = compareRevisions(before, revision("See ", linked), catalog);
  assert.deepEqual(otherText.latestLines, ["See " + label]);
});

test("draft versions commit atomically, replay safely and restore earlier snapshots for the owner", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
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
  for (const file of ["20261127223611_first_research_workflow.sql", "20261203014111_project_citation_style.sql",
    "20261204062251_research_project_revisions.sql", "20261207141126_require_saved_manuscript_revision.sql"]) {
    await db.exec(await readFile(new URL("../supabase/migrations/" + file, import.meta.url), "utf8"));
  }
  const original = draft("Original words", 1);
  const edit = draft("First tab’s words");
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version,draft,draft_version)
    values ($1,$2,'Research project','undergraduate','proposal','research-discovery-v1',$3,4)`, [project, owner, original]);
  const legacyDraft: Draft = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Legacy edit" }] }] };
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version)
    values ($1,$2,'Legacy research project','undergraduate','proposal','research-discovery-v1')`, [legacyProject, owner]);
  const save = async (who: string, version: number, id: number, origin: string, document: Draft | null, style: string | null, restore?: number, projectId = project) =>
    (await db.query<{ result: unknown }>("select public.commit_research_project_revision($1,$2,$3,$4,$5,$6,$7,$8) as result",
      [who, projectId, version, operation(id), origin, document, style, restore ?? null])).rows[0].result;
  await db.exec("set role service_role");
  const legacySave = (id: string, version: number) => db.query(`update public.research_projects
    set draft=$1, draft_version=$2 + 1, updated_at=now()
    where id=$3 and owner_id=$4 and draft_version=$2 returning draft_version`, [legacyDraft, version, id, owner]);
  assert.deepEqual((await legacySave(legacyProject, 0)).rows, [{ draft_version: 1 }]);
  assert.deepEqual(await save(owner, 1, 4, "manual", legacyDraft, "apa", undefined, legacyProject), { status: "saved", version: 2 });
  await assert.rejects(legacySave(legacyProject, 2), /must be saved with its revision/);
  await assert.rejects(legacySave(project, 4), /must be saved with its revision/);
  assert.deepEqual(await save(other, 4, 1, "manual", edit, "apa"), { status: "not-found" });
  assert.deepEqual(await save(owner, 4, 1, "manual", draft("New orphan", 2), "apa"), { status: "invalid-source" });
  assert.deepEqual(await save(owner, 4, 1, "autosave", edit, "harvard1"), { status: "saved", version: 5 });
  assert.deepEqual(await save(owner, 4, 2, "manual", draft("Second tab"), "apa"), { status: "conflict" });
  assert.deepEqual(await save(owner, 4, 1, "autosave", edit, "harvard1"), { status: "saved", version: 5 });
  assert.deepEqual(await save(owner, 4, 1, "autosave", draft("Different payload"), "harvard1"), { status: "invalid" });
  assert.deepEqual(await save(owner, 5, 2, "restored", null, null, 3), { status: "missing-revision" });
  assert.deepEqual(await save(owner, 5, 2, "restored", null, null, 4), { status: "saved", version: 6 });
  assert.deepEqual(await save(owner, 5, 2, "restored", null, null, 4), { status: "saved", version: 6 });
  assert.deepEqual(await save(owner, 6, 3, "manual", draft("Repaired text with inherited orphan", 1), "apa"), { status: "saved", version: 7 });
  await assert.rejects(legacySave(project, 7), /must be saved with its revision/);
  assert.deepEqual((await db.query("select version,origin,restored_from,document,citation_style from public.research_project_revisions where project_id=$1 order by version", [project])).rows,
    [{ version: 4, origin: "initial", restored_from: null, document: original, citation_style: "apa" },
      { version: 5, origin: "autosave", restored_from: null, document: edit, citation_style: "harvard1" },
      { version: 6, origin: "restored", restored_from: 4, document: original, citation_style: "apa" },
      { version: 7, origin: "manual", restored_from: null, document: draft("Repaired text with inherited orphan", 1), citation_style: "apa" }]);
  assert.deepEqual((await db.query("select draft, draft_version, citation_style from public.research_projects where id=$1", [project])).rows,
    [{ draft: draft("Repaired text with inherited orphan", 1), draft_version: 7, citation_style: "apa" }]);
  await assert.rejects(db.query("update public.research_project_revisions set origin = 'manual'"), /permission denied/);

  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.deepEqual((await db.query("select * from public.research_project_revisions")).rows, []);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.equal((await db.query("select * from public.research_project_revisions")).rows.length, 6);
  await assert.rejects(save(owner, 7, 4, "manual", edit, "apa"), /permission denied/);
});
