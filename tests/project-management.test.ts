import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { projectManagementInput } from "../lib/project-management.ts";
import { findDraftSections, projectSearchExcerpt } from "../lib/project-search.ts";
import { startingProfile } from "../lib/research-profile.ts";
import { draftSchema } from "../lib/workflow.ts";

const owner = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
const other = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const [original, copy, source, textId, guide, orphan] = [1, 2, 3, 4, 5, 6].map(id);

test("management actions validate versions, project names and replay identifiers", () => {
  const rename = { action: "rename", version: 0, operationId: id(30), title: "  Rename me  " };
  assert.equal(projectManagementInput.parse(rename).action, "rename");
  assert.equal(projectManagementInput.safeParse({ ...rename, version: -1 }).success, false);
  assert.equal(projectManagementInput.safeParse({ ...rename, title: "  " }).success, false);
  assert.equal(projectManagementInput.safeParse({ ...rename, ownerId: other }).success, false);
});

test("project search groups saved paragraphs by stable section and keeps the matched excerpt", () => {
  const draft = draftSchema.parse({ type: "doc", content: [
    { type: "sectionHeading", attrs: { id: "methods", title: "Methods", level: 1 } },
    { type: "paragraph", content: [{ type: "text", text: "Background. ".repeat(70) + "Credit " },
      { type: "text", text: "access matters.", marks: [{ type: "bold" }] }] },
    { type: "sectionHeading", attrs: { id: "credit", title: "Credit access", level: 2 } },
    { type: "paragraph", content: [{ type: "text", text: "Credit access appears again." }] },
  ] });
  const hits = findDraftSections(draft, "CREDIT ACCESS");
  assert.deepEqual(hits.map(({ id }) => id), ["credit", "methods"]);
  assert.equal(hits[0].excerpt, "Credit access appears again.");
  assert.match(hits[1].excerpt, /^….*Credit access matters\.$/);
  assert.equal(projectSearchExcerpt("A short excerpt", "unused"), "A short excerpt");
});

test("project lifecycle is private, and duplication atomically remaps the saved research records", async (t) => {
  const db = new PGlite({ extensions: { pg_trgm, vector } });
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;
  `);
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(file, migrations), "utf8"));
  }
  const draft = draftSchema.parse({ type: "doc", content: [
    { type: "sectionHeading", attrs: { id: "methods", title: "Methods", level: 1 } },
    { type: "paragraph" },
    { type: "paragraph", content: [{ type: "text", text: "Sample." },
      { type: "citation", attrs: { sourceId: source } }, { type: "citation", attrs: { sourceId: orphan } },
      { type: "citation", attrs: { sourceId: orphan } }] },
  ] });
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  await db.exec("set role service_role");
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version,draft,citation_style,draft_version)
    values ($1,$2,'Original project','masters','completed','research-discovery-v1',$3,'harvard1',2)`, [original, owner, draft]);
  await db.query(`insert into public.research_sources(id,project_id,owner_id,provider_work_id,source_key,record,
    verification,reference,verified_at) values ($1,$2,$3,'W123',repeat('a',64),'{"title":"A real source"}','verified','{}',now())`,
  [source, original, owner]);
  await db.query(`insert into public.research_source_texts
    (id,source_id,project_id,owner_id,kind,locator,body,origin,rights_basis,attestation)
    values ($1,$2,$3,$4,'excerpt','Page 5','A tagged evidence passage.','pasted','owner','source-text-v1')`,
  [textId, source, original, owner]);
  await db.query(`update public.research_evidence_passages set embedding=array_prepend(1, array_fill(0,ARRAY[1535]))::extensions.vector,
    embedding_model='test-embedding' where text_id=$1`, [textId]);
  await db.query(`insert into public.research_matrix_fields
    (project_id,owner_id,source_id,field,status,detail,text_id,passage_no,version)
    values ($1,$2,$3,'findings','recorded','A recorded result.',$4,1,4)`, [original, owner, source, textId]);
  await db.query(`insert into public.research_manuscript_imports(id,project_id,owner_id,purpose,file_name,format,size_bytes,sha256,original,state,sections)
    values ($1,$2,$3,'programme-guide','Guide.txt','txt',1,repeat('a',64),decode('78','hex'),'failed','[]')`, [guide, original, owner]);
  const profile = { ...startingProfile("Original topic"), citedRules: [
    { id: id(20), sourceId: guide, requirement: "Report eligibility.", locator: "Page 4", chapterId: "methods" },
  ] };
  await db.query("select public.commit_research_profile($1,$2,0,$3,$4)", [owner, original, id(21), profile]);
  const noteId = id(22);
  const saveNote = async (user: string, version: number | null, body: string, link = source) =>
    (await db.query<{ response: { status: string } }>(
      "select public.save_research_project_note($1,$2,$3,$4,$5,$6,$7,$8) as response",
      [user, original, noteId, version, "Recruitment note", body, "methods", link])).rows[0].response.status;
  assert.equal(await saveNote(other, null, "Unauthorized observation."), "not-found");
  await assert.rejects(saveNote(owner, null, "A note with the wrong source.", orphan), { code: "23503" });
  assert.equal(await saveNote(owner, null, "Record a tagged observation."), "saved");
  assert.equal(await saveNote(owner, null, "Record a tagged observation."), "saved");
  assert.equal(await saveNote(owner, 0, "Record a tagged project observation."), "saved");
  assert.equal(await saveNote(owner, 0, "Stale text."), "conflict");

  const manage = async (user: string, project: string, version: number, operation: number, action: string, title?: string) =>
    (await db.query<{ response: unknown }>("select public.manage_research_project($1,$2,$3,$4,$5,$6) as response",
      [user, project, version, id(operation), action, title ?? null])).rows[0].response;
  const duplicate = async (user: string, version: number, destination = copy) =>
    (await db.query<{ response: unknown }>("select public.duplicate_research_project($1,$2,$3,$4,$5) as response",
      [user, original, version, destination, "Independent copy"])).rows[0].response;
  assert.deepEqual(await manage(other, original, 0, 31, "trash"), { status: "not-found" });
  assert.deepEqual(await duplicate(other, 0), { status: "not-found" });
  assert.deepEqual(await manage(owner, original, 0, 31, "rename", "Renamed original"), { status: "saved", id: original });
  assert.deepEqual(await manage(owner, original, 0, 31, "rename", "Renamed original"), { status: "saved", id: original });
  assert.deepEqual(await manage(owner, original, 0, 32, "trash"), { status: "conflict" });
  assert.deepEqual(await manage(owner, original, 1, 33, "archive"), { status: "saved", id: original });
  assert.deepEqual(await duplicate(owner, 2), { status: "saved", id: copy });
  assert.deepEqual(await duplicate(owner, 2), { status: "saved", id: copy });
  assert.deepEqual(await manage(owner, original, 2, 34, "trash"), { status: "saved", id: original });
  assert.deepEqual(await duplicate(owner, 3, id(100)), { status: "conflict" });
  const search = (project: string, query: string, kind = "all") => db.query<{ kind: string; id: string }>(
    "select kind,id from public.find_research_project_records($1,$2,$3)", [project, query, kind]);
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await search(original, "tagged")).rows, []);
  assert.deepEqual((await db.query("select id from public.research_project_notes where project_id=$1", [original])).rows, []);
  await db.exec("reset role; set role service_role");
  assert.deepEqual(await manage(owner, original, 3, 35, "restore"), { status: "saved", id: original });

  const copied = (await db.query<{
    title: string; lifecycle: string; draft_version: number; citation_style: string; draft: typeof draft;
  }>("select title,lifecycle,draft_version,citation_style,draft from public.research_projects where id=$1", [copy])).rows[0];
  assert.deepEqual([copied.title, copied.lifecycle, copied.draft_version, copied.citation_style], ["Independent copy", "active", 0, "harvard1"]);
  const copiedDraft = draftSchema.parse(copied.draft);
  const citations = copiedDraft.content.flatMap((block) => block.type === "paragraph"
    ? (block.content ?? []).flatMap((node) => node.type === "citation" ? [node.attrs.sourceId] : []) : []);
  const copiedSource = (await db.query<{ id: string }>("select id from public.research_sources where project_id=$1", [copy])).rows[0].id;
  assert.equal(citations[0], copiedSource);
  assert.notEqual(copiedSource, source);
  assert.notEqual(citations[1], orphan);
  assert.equal(citations[1], citations[2]);
  const copiedEvidence = (await db.query<{ text_id: string; source_id: string; body: string; embedding_model: string }>(
    "select text_id,source_id,body,embedding_model from public.research_evidence_passages where project_id=$1", [copy])).rows[0];
  assert.notEqual(copiedEvidence.text_id, textId);
  assert.deepEqual(copiedEvidence, { text_id: copiedEvidence.text_id, source_id: copiedSource,
    body: "A tagged evidence passage.", embedding_model: "test-embedding" });
  assert.deepEqual((await db.query("select text_id,version from public.research_matrix_fields where project_id=$1", [copy])).rows,
    [{ text_id: copiedEvidence.text_id, version: 1 }]);
  const copiedGuide = (await db.query<{ id: string; bytes: string }>(
    "select id,encode(original,'hex') as bytes from public.research_manuscript_imports where project_id=$1", [copy])).rows[0];
  assert.notEqual(copiedGuide.id, guide);
  assert.equal(copiedGuide.bytes, "78");
  assert.deepEqual((await db.query("select version,profile from public.research_profile_revisions where project_id=$1", [copy])).rows,
    [{ version: 0, profile: { ...profile, citedRules: [{ ...profile.citedRules[0], sourceId: copiedGuide.id }] } }]);
  const copiedNote = (await db.query<{ id: string; source_id: string; version: number }>(
    "select id,source_id,version from public.research_project_notes where project_id=$1", [copy])).rows[0];
  assert.notEqual(copiedNote.id, noteId);
  assert.deepEqual(copiedNote, { id: copiedNote.id, source_id: copiedSource, version: 0 });
  await db.query("delete from public.research_source_texts where id=$1", [copiedEvidence.text_id]);
  assert.deepEqual((await db.query("select text_id from public.research_matrix_fields where project_id=$1", [copy])).rows, [{ text_id: null }]);
  assert.deepEqual((await db.query("select text_id from public.research_matrix_fields where project_id=$1", [original])).rows, [{ text_id: textId }]);

  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.deepEqual((await db.query("select id from public.research_projects")).rows, []);
  assert.deepEqual((await search(original, "recruitment")).rows, []);
  await assert.rejects(saveNote(owner, 1, "Unauthorised write."), { code: "42501" });
  await assert.rejects(manage(owner, original, 4, 36, "trash"), { code: "42501" });
  await assert.rejects(duplicate(owner, 4, id(100)), { code: "42501" });
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await search(original, "TAGGED PROJECT")).rows, [{ kind: "notes", id: noteId }]);
  assert.deepEqual((await search(original, "tagged", "sources")).rows, []);
  assert.deepEqual((await search(copy, "real source")).rows, [{ kind: "sources", id: copiedSource }]);
  assert.deepEqual((await search(original, "%_")).rows, []);
});
