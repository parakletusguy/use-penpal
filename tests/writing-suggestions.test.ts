import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { startingProfile } from "../lib/research-profile.ts";
import { applyWritingText, readWritingSelection, validateWritingOutput, writingRequest } from "../lib/writing-suggestions.ts";
import { citedSourceIds, draftSchema } from "../lib/workflow.ts";

const owner = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
const other = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
const identifier = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const sourceId = identifier(1);
const draft = draftSchema.parse({ type: "doc", content: [
  { type: "sectionHeading", attrs: { id: "methods", title: "Methods", level: 1 } },
  { type: "paragraph", content: [
    { type: "text", text: "The survey will include 50 households.", marks: [{ type: "bold" }] },
    { type: "text", text: " " }, { type: "citation", attrs: { sourceId } },
  ] },
] });
const original = "The survey will include 50 households.";
const proposal = "The survey will cover 50 households.";
const span = { paragraph: 0, from: 0, to: original.length };

test("writing selection is versionable without losing existing citation nodes or formatting", () => {
  const selected = readWritingSelection(draft, span);
  assert.equal(selected?.original, original);
  assert.equal(selected?.sectionId, "methods");
  assert.deepEqual(selected?.sourceIds, [sourceId]);
  assert.equal(readWritingSelection(draft, { ...span, to: span.to + 1 }), null);
  assert.equal(readWritingSelection(draft, { ...span, to: span.to + 2 }), null);
  assert.equal(applyWritingText(draft, span, "Stale text", proposal), null);
  const applied = applyWritingText(draft, span, original, proposal);
  assert.ok(applied);
  assert.deepEqual(citedSourceIds(applied), [sourceId]);
  assert.deepEqual(applied.content[1], { type: "paragraph", content: [
    { type: "text", text: proposal, marks: [{ type: "bold" }] },
    { type: "text", text: " " }, { type: "citation", attrs: { sourceId } },
  ] });
});

test("writing requests require consent and reject new numerical details or invented excerpts", () => {
  const request = { action: "generate", id: identifier(2), version: 0, mode: "clarity", span, abstractSourceId: sourceId };
  assert.equal(writingRequest.safeParse(request).success, false);
  assert.equal(writingRequest.safeParse({ ...request, consent: "selected-writing-v1" }).success, false);
  const confirmed = { ...request, includeContext: false, consent: "selected-writing-v2", fingerprint: "a".repeat(64) };
  assert.equal(writingRequest.safeParse(confirmed).success, true);
  assert.equal(writingRequest.safeParse({ ...confirmed, fingerprint: undefined }).success, false);
  assert.equal(writingRequest.safeParse({ ...confirmed, context: { topic: "Injected" } }).success, false);
  const response = { replacement: proposal, explanation: "Removed redundant wording.", evidenceQuote: "50 households" };
  assert.deepEqual(validateWritingOutput(response, original, "We surveyed 50 households."), response);
  assert.throws(() => validateWritingOutput(response, original), /Unsupported evidence/);
  assert.throws(() => validateWritingOutput({ ...response, evidenceQuote: null, replacement: "The survey covers 80 households." },
    original), /unsupported numeric/);
  assert.equal(validateWritingOutput({ ...response, evidenceQuote: null, replacement: original }, original), null);
});

test("accepted suggestions create one owner-scoped revision and stale or rejected suggestions cannot apply", async (t) => {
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
  const folder = new URL("../supabase/migrations/", import.meta.url);
  for (const migration of (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(migration, folder), "utf8"));
  }
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  const project = identifier(3);
  const [accepted, staleDraft, staleProfile, rejected] = [4, 5, 6, 7].map(identifier);
  await db.exec("set role service_role");
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version,draft)
    values ($1,$2,'A private study','masters','proposal','research-discovery-v1',$3)`, [project, owner, draft]);
  const stage = (id: string, version: number) => db.query(`insert into public.research_writing_suggestions
    (id,project_id,owner_id,draft_version,profile_version,span,mode,original,proposal,explanation,section,sources,model,skill_version)
    values ($1,$2,$3,$4,0,$5,'clarity',$6,$7,'Clearer wording.','Methods','[]','test-model','selected-writing-v1')`,
  [id, project, owner, version, span, original, proposal]);
  await stage(accepted, 0);
  await stage(staleDraft, 0);
  await stage(staleProfile, 1);
  await stage(rejected, 1);
  const replacement = "The survey will cover a sample of 50 households.";
  const applied = applyWritingText(draft, span, original, replacement);
  const decide = async (user: string, id: string, text: string | null, document: object | null) =>
    (await db.query<{ result: unknown }>("select public.decide_research_writing_suggestion($1,$2,$3,$4,$5) as result",
      [user, project, id, text, document])).rows[0].result;
  assert.ok(applied);
  assert.deepEqual(await decide(other, accepted, replacement, applied), { status: "not-found" });
  assert.deepEqual(await decide(owner, accepted, replacement, applied), { status: "saved", version: 1 });
  assert.deepEqual(await decide(owner, accepted, replacement, applied), { status: "saved", version: 1 });
  assert.deepEqual(await decide(owner, staleDraft, replacement, applied), { status: "conflict" });
  assert.deepEqual(await decide(owner, rejected, null, null), { status: "rejected" });
  assert.deepEqual(await decide(owner, rejected, proposal, applied), { status: "conflict" });
  const profile = { ...startingProfile("A private study"), topic: "Updated topic" };
  await db.query("select public.commit_research_profile($1,$2,0,$3,$4)", [owner, project, identifier(8), profile]);
  assert.deepEqual(await decide(owner, staleProfile, proposal, applied), { status: "conflict" });
  const receipt = await db.query(`select revision.document, suggestion.applied_text, suggestion.status
    from public.research_project_revisions revision join public.research_writing_suggestions suggestion
      on suggestion.project_id = revision.project_id and suggestion.applied_version = revision.version`);
  assert.deepEqual(receipt.rows, [{ document: applied, applied_text: replacement, status: "applied" }]);
  assert.deepEqual((await db.query("select draft_version from public.research_projects")).rows, [{ draft_version: 1 }]);
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.deepEqual((await db.query("select id from public.research_writing_suggestions")).rows, []);
  await assert.rejects(decide(owner, staleProfile, proposal, applied), { code: "42501" });
});
