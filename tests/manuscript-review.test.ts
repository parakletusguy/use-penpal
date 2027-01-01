import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import type { ClaimAssessment } from "../lib/claims.ts";
import { assessExportReadiness } from "../lib/export-readiness.ts";
import { reviewManuscript } from "../lib/manuscript-review.ts";
import type { PublicationNotice } from "../lib/publication-status.ts";
import { startingProfile } from "../lib/research-profile.ts";
import { reviewWritingPath } from "../lib/review-model.ts";
import type { Draft, SavedSource } from "../lib/workflow.ts";

const id = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const heading = (name: string, title: string): Draft["content"][number] => ({ type: "sectionHeading", attrs: { id: name, title, level: 1 } });
const paragraph = (text: string, source?: string): Draft["content"][number] => ({ type: "paragraph", content: [
  { type: "text", text }, ...(source ? [{ type: "citation" as const, attrs: { sourceId: source } }] : []),
] });

test("manuscript review locates seeded structure, evidence, wording, cross-chapter and overlap findings", () => {
  const copied = "The household credit survey recorded each application outcome by district and verified the records using the project log.";
  const claim = "This proves that the application caused household income to rise.";
  const doc: Draft = { type: "doc", content: [heading("introduction", "Introduction"), paragraph(copied),
    heading("literature", "Literature review"), paragraph("A survey found that 40% of applicants reported a delay."), paragraph(claim, id(1)),
    heading("methods", "Methods"), paragraph("Sample size: 100 participants\nStudy design: Cross-sectional\nData collection period: January 2025\nFinding 1: Credit delays were common\nKey term: Borrower — Applicant with credit"),
    heading("results", "Results"), paragraph("Sample size: 120 participants\nResearch design: Cohort\nData collection period: February 2025\nFinding 1: Credit delays were rare\nKey term: Borrower — Any applicant"),
    heading("discussion", "Discussion"), paragraph(copied), paragraph("A missing source supports this passage.", id(2))] };
  const source: SavedSource = { id: id(1), title: "Observed applications", authors: ["Ada Example"], year: 2025, doi: null,
    workId: null, provider: "manual", manualType: "report", publication: "Study group", abstract: null, url: null,
    retrievedAt: "2026-12-05T00:00:00Z", reference: null, verification: "unresolved", verifiedAt: null };
  const checked: ClaimAssessment = { id: id(3), source_id: id(1), draft_version: 0, paragraph_no: 2, span_start: 0, span_end: claim.length,
    claim, text_id: null, passage_no: null, evidence_access: "abstract", status: "partial", rationale: "The source only describes association.",
    excerpt: null, model: null, assessment_version: "claim-support-v1", reviewer_status: "unsupported", reviewer_note: "The source contains no causal result.",
    review_version: 1, created_at: "2026-12-05T00:00:00Z" };
  const profile = startingProfile("Household finance");
  const { findings, limited } = reviewManuscript(doc, profile, "completed", [source], [], [checked]);
  assert.equal(limited, false);
  assert.deepEqual(findings.slice(0, 2).map(({ title, severity, location }) => [title, severity, location?.paragraph]), [
    ["Claim needs supporting evidence", "critical", 3], ["Source missing", "critical", 7],
  ]);
  for (const name of ["Sample size", "Research design", "Data collection period", "Finding 1", "Term borrower"]) {
    const issue = findings.find(({ title }) => title === `${name} differs across chapters`);
    assert.equal(issue?.location?.paragraph, 5);
    assert.equal(issue?.earlier?.paragraph, 4);
  }
  assert.equal(findings.find(({ category }) => category === "argument")?.location?.paragraph, 3);
  assert.equal(findings.find(({ title }) => title === "Reported result has no citation")?.location?.paragraph, 2);
  assert.equal(findings.find(({ category }) => category === "limitations")?.location?.section?.id, "discussion");
  const overlap = findings.find(({ category }) => category === "overlap");
  assert.equal(overlap?.location?.paragraph, 6);
  assert.equal(overlap?.earlier?.paragraph, 1);
  assert.equal(overlap?.location?.excerpt, overlap?.earlier?.excerpt);
  assert.equal(reviewWritingPath(id(5), overlap!.location!, 8), `/app/projects/${id(5)}?view=write&paragraph=6&reviewVersion=8`);
  assert.deepEqual(reviewManuscript(doc, profile, "completed", [source], [], [checked]).findings, findings);
  const empty: Draft = { type: "doc", content: [heading("introduction", "Introduction"), { type: "paragraph" }, heading("methods", "Planned methods")] };
  const proposal = reviewManuscript(empty, profile, "proposal", [], [], []);
  assert.deepEqual(new Set(proposal.findings.map(({ category }) => category)), new Set(["structure", "methods"]));
});

test("a publication decision cannot clear a new correction of the same kind on the same revision", () => {
  const draft: Draft = { type: "doc", content: [
    heading("introduction", "Introduction"), paragraph("Records cover two districts.", id(1)),
    heading("methods", "Methods"), paragraph("Review of records."),
  ] };
  const source: SavedSource = { id: id(1), title: "Test report", authors: ["A. Example"], year: 2026,
    doi: "10.1234/study", workId: null, provider: "crossref", publication: "Example", abstract: null, url: null,
    retrievedAt: "2026-12-01T00:00:00Z", verifiedAt: "2026-12-01T00:00:00Z", verification: "verified",
    reference: { type: "article-journal", DOI: "10.1234/study", title: "Test report", author: [{ family: "Example" }],
      issued: { "date-parts": [[2026]] }, "container-title": "Example" } };
  const review = (notices: PublicationNotice[], checkedAt = "2026-12-30T00:00:00Z", truncated = false) =>
    reviewManuscript(draft, startingProfile("Records"), "proposal",
      [{ ...source, publicationStatus: { crossref: { checkedAt, notices, allUpdatesChecked: true, truncated } } }], [], []);
  const first: PublicationNotice = { kind: "correction", doi: "10.1234/first", date: "2026-12-03", origin: "publisher" };
  const second = { ...first, doi: "10.1234/second" };
  const saved = review([first], "2026-12-05T00:00:00Z").findings[0];
  assert.equal(saved.title, "Correction notice");
  const decision = { finding_key: saved.key, state: "acknowledged" as const, note: "Checked the first correction",
    version: 1, updated_at: "2026-12-05T01:00:00Z" };
  const readiness = (notices: PublicationNotice[]) => assessExportReadiness(1,
    { ...review(notices), decisions: [decision], version: 1, profileVersion: 1 }, [], true);
  assert.equal(readiness([first]).eligible, true);
  for (const changed of [[first, second], [second], [{ ...first, date: "2026-12-10" }],
    [{ ...first, origin: "retraction-watch" as const }]]) {
    const result = readiness(changed);
    assert.equal(result.eligible, false);
    assert.equal(result.findings[0].state, "open");
  }
  assert.deepEqual(review([first, second]), review([second, first]));
  assert.doesNotMatch(JSON.stringify(review([first, second])), /10\.1234\/second/);
  const limited = review([first], "2026-12-05T00:00:00Z", true).findings[0];
  assert.notEqual(review([first], "2026-12-30T00:00:00Z", true).findings[0].key, limited.key);
  assert.equal(review([{ ...first, kind: "retraction" }]).findings[0].severity, "critical");
});

test("a decision about one passage cannot clear another claim check on the same revision", () => {
  const text = "Reported visits increased by 70%.";
  const draft: Draft = { type: "doc", content: [
    heading("introduction", "Introduction"), paragraph(text, id(1)),
    heading("methods", "Methods"), paragraph("Review of records."),
  ] };
  const source: SavedSource = { id: id(1), title: "Test report", authors: ["A. Example"], year: 2026, doi: null,
    workId: null, provider: "manual", manualType: "report", publication: "Example", abstract: null, url: null,
    retrievedAt: "2026-12-20T00:00:00Z", reference: null, verification: "unresolved", verifiedAt: null };
  const check = (n: number): ClaimAssessment => ({
    id: id(n), source_id: source.id, draft_version: 1, paragraph_no: 0, span_start: 0, span_end: text.length,
    claim: text, text_id: id(10 + n), passage_no: 1, evidence_access: "excerpt", status: "partial",
    rationale: "The passage supports part of the claim. Other details need additional evidence.",
    excerpt: "Excerpt number " + n + " in this fictional study.", model: "test", assessment_version: "claim-support-v1",
    reviewer_status: null, reviewer_note: null, review_version: 0, created_at: "2026-12-20T00:00:00Z",
  });
  const review = (...claims: ClaimAssessment[]) => reviewManuscript(draft, startingProfile("Visits"), "proposal", [source], [], claims);
  const first = check(2), second = check(3);
  const saved = review(first).findings[0];
  const decision = { finding_key: saved.key, state: "acknowledged" as const, note: "Reviewed only the first excerpt",
    version: 1, updated_at: "2026-12-20T01:00:00Z" };
  const readiness = (...claims: ClaimAssessment[]) => assessExportReadiness(1,
    { ...review(...claims), decisions: [decision], version: 1, profileVersion: 1 }, [], true);
  assert.equal(readiness(first).eligible, true);
  const result = readiness(second, first);
  assert.equal(result.eligible, false);
  assert.deepEqual(result.findings.map(f => f.state).sort(), ["acknowledged", "open"]);
  const pair = review(first, second);
  assert.equal(pair.findings.length, 2);
  assert.deepEqual(review(second, first), pair);
  assert.deepEqual(review(first, first), review(first));
  for (const item of [first, second]) {
    const finding = pair.findings.find(f => f.claim?.id === item.id);
    assert.equal(finding?.key, review(item).findings[0].key);
    assert.equal(finding?.claim?.text_id, item.text_id);
    assert.equal(finding?.claim?.passage_no, 1);
  }
  assert.match(result.findings[0].location, /Claim check 1 · Excerpt supplied · Passage 1/);
  assert.match(result.findings[1].location, /Claim check 2 · Excerpt supplied · Passage 1/);
  assert.equal(readiness({ ...first, id: id(4) }).eligible, false);
  const corrected = { ...first, reviewer_status: "partial" as const, reviewer_note: first.rationale, review_version: 1 };
  assert.equal(readiness(corrected).eligible, false);
  assert.equal(readiness({ ...first, text_id: null, passage_no: null, evidence_access: "abstract" }).eligible, false);
  const critical = readiness({ ...corrected, reviewer_status: "unsupported" });
  assert.equal(critical.findings[0].severity, "Critical");
  assert.equal(critical.eligible, false);
});

test("a combined ethics section can explain an inference limit without repeating the heading", () => {
  const profile = startingProfile("Synthetic class sizes");
  function review(ethics: string, introduction = "Compare scores in two groups.") {
    const draft: Draft = { type: "doc", content: [
      heading("introduction", "Introduction"), paragraph(introduction),
      heading("methods", "Research design"), paragraph("Compare independent group means using a Welch test."),
      { type: "sectionHeading", attrs: { id: "ethics", title: "Ethics and limitations", level: 2 } },
      paragraph(ethics), heading("results", "Results"), { type: "paragraph" },
    ] };
    return reviewManuscript(draft, profile, "completed", [], [], []).findings;
  }
  const synthetic = "The scores are invented and separate from the published study. No participant data are used. "
    + "With only four scores per group, an unusual score can strongly influence the comparison. "
    + "The exercise cannot establish a causal effect.";
  for (const text of [synthetic, "These observations do not establish causality.",
    "We cannot infer a causal relationship from this design."]) {
    assert.deepEqual(review(text).map(f => f.title), ["Results need text"]);
  }
  for (const text of ["No participant data are used.", "We assessed whether the study could establish causality.",
    "The exercise establishes a causal effect."]) {
    const issues = review(text, "Earlier studies cannot establish a causal effect.");
    assert.equal(issues.find(f => f.category === "limitations")?.location?.section?.id, "ethics");
  }
});


test("discussion recognizes explicit limits of the study while retaining missing results", () => {
  const profile = startingProfile("Class size and assessment scores");
  function review(discussion: string) {
    const draft: Draft = { type: "doc", content: [
      heading("introduction", "Introduction"), paragraph("Compare two groups."),
      heading("methods", "Methods"), paragraph("Compare independent group means."),
      heading("results", "Results"), { type: "paragraph" },
      heading("discussion", "Discussion"), paragraph(discussion),
    ] };
    return reviewManuscript(draft, profile, "completed", [], [], []).findings.map(f => f.title);
  }
  const saved = "With four observations per group, the estimated difference is sensitive to individual scores. "
    + "These simulated data cannot establish causality or predict the effect of changing class size in a school.";
  for (const text of [saved, "Our findings do not establish a causal link.", "This design cannot prove causation."]) {
    assert.deepEqual(review(text), ["Results need text"]);
  }
  for (const text of ["Prior studies cannot establish causality.", "These results suggest earlier studies cannot prove causation.",
    "Our data establish a causal effect.", "“These data cannot establish causality,” the other authors wrote."]) {
    assert.ok(review(text).includes("Limitations need a discussion"));
  }
});

test("causal overstatements block readiness until the saved wording is corrected", () => {
  const profile = startingProfile("Local parking patterns");
  const report = (version: number, conclusion: string) => {
    const draft: Draft = { type: "doc", content: [
      heading("introduction", "Introduction"), paragraph("The study examined changes in parking activity."),
      heading("methods", "Methods"), paragraph("We compared local parking records across two seasons."),
      heading("discussion", "Discussion"), paragraph(conclusion),
      heading("limits", "Limitations"), paragraph("The comparison covered a single location."),
    ] };
    return { ...reviewManuscript(draft, profile, "completed", [], [], []), version, profileVersion: 0, decisions: [] };
  };
  const before = report(2, "The parking audit proves the fee change caused the queue to shrink.");
  assert.deepEqual(before.findings.map(({ category, severity, location }) => [category, severity, location?.paragraph]),
    [["argument", "major", 3]]);
  assert.equal(assessExportReadiness(2, before, [], true).eligible, false);
  assert.equal(assessExportReadiness(3, before, [], true).eligible, false);

  const revised = report(3, "Fewer drivers queued after the fee change. The comparison cannot reliably prove the change caused the decline.");
  assert.deepEqual(revised.findings, []);
  assert.equal(assessExportReadiness(3, revised, [], true).eligible, true);

  const quoted = report(2, "One resident said, “This proves the change led to shorter queues.” The audit recorded the resident’s view.");
  assert.deepEqual(quoted.findings, []);
  const laterAssertion = report(2, "The survey does not necessarily prove the change caused the decline. The audit proves the fee change led to shorter queues.");
  assert.equal(laterAssertion.findings[0]?.category, "argument");

  const flagged = (sentence: string) => report(2, sentence).findings.some(({ category }) => category === "argument");
  for (const sentence of ["This audit proved that the new timetable caused higher attendance.",
    "The audit proved the fee change led to shorter queues.", "The trial has proven that the lamp works.",
    "The checklist proved useful, and the audit proved the fee change caused shorter queues."]) assert.equal(flagged(sentence), true, sentence);
  for (const sentence of ["The checklist proves useful for understanding what caused delays.",
    "Recruitment proved very difficult when transport costs resulted in absences.", "The form proved to be a burden and caused delays.",
    "The survey did not prove the change caused the decline.", "Staff improved the form that caused delays.",
    "A proven method caused few delays."]) assert.equal(flagged(sentence), false, sentence);
});

async function reviewDatabase(t: TestContext) {
  const db = new PGlite({ extensions: { pg_trgm, vector } });
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;`);
  const folder = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(name, folder), "utf8"));
  }
  return db;
}

async function reviewWithRemovedEvidence(t: TestContext) {
  const db = await reviewDatabase(t);
  const owner = id(21), other = id(22), project = id(23), source = id(24);
  const removed = id(25), retained = id(26);
  const claim = "Households reported protective barriers.";
  const draft = { type: "doc", content: [paragraph(claim, source)] };
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  await db.exec("set role service_role");
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version,draft)
    values ($1,$2,'Evidence retention','paper','completed','research-discovery-v1',$3)`, [project, owner, draft]);
  await db.query(`insert into public.research_sources(id,project_id,owner_id,provider_work_id,source_key,record,verification)
    values ($1,$2,$3,'W123',repeat('a',64),'{}','unresolved')`, [source, project, owner]);
  for (const [textId, assessment] of [[removed, id(27)], [retained, id(28)]]) {
    await db.query(`insert into public.research_source_texts
      (id,source_id,project_id,owner_id,kind,locator,body,origin,rights_basis,attestation)
      values ($1,$2,$3,$4,'excerpt','Results','Synthetic supporting passage.','pasted','owner','source-text-v1')`,
    [textId, source, project, owner]);
    await db.query(`insert into public.research_claim_assessments
      (id,owner_id,project_id,source_id,draft_version,paragraph_no,span_start,span_end,claim,text_id,passage_no,
       evidence_access,status,rationale,excerpt,model,assessment_version)
      values ($1,$2,$3,$4,0,0,0,$5,$6,$7,1,'excerpt','supported','Private rationale.',
        'Synthetic supporting passage.','fixture-model','claim-support-v1')`,
    [assessment, owner, project, source, claim.length, claim, textId]);
  }
  const remove = async (who: string) => (await db.query<{ removed: boolean }>(
    "select public.delete_research_source_text($1,$2,$3,$4) as removed", [who, project, source, removed])).rows[0].removed;
  assert.equal(await remove(other), false);
  assert.equal(await remove(owner), true);
  return { db, owner, other, project, source, retained, claim, remove };
}

test("removing a passage keeps only an owner-scoped reassessment marker and preserves unrelated evidence", async (t) => {
  const { db, owner, other, project, source, retained, claim, remove } = await reviewWithRemovedEvidence(t);
  assert.equal(await remove(owner), true, "A retried removal cannot create a second marker");
  for (const scope of [project, null]) {
    const snapshot = await db.query<{ pending: Record<string, unknown>[] }>(
      "select public.read_research_privacy_snapshot($1,$2) #> '{data,projects,0,claimReassessments}' as pending",
      [owner, scope]);
    assert.equal(snapshot.rows[0].pending.length, 1);
    assert.equal(snapshot.rows[0].pending[0].source_id, source);
    assert.doesNotMatch(JSON.stringify(snapshot.rows[0].pending), /Private rationale|Synthetic supporting passage/);
  }
  await assert.rejects(db.query("update public.research_claim_assessments set reassesses = '{}'"), { code: "42501" });
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  const markers = "select * from public.research_claim_reassessments";
  assert.deepEqual((await db.query(markers)).rows, []);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await db.query("select id from public.research_source_texts")).rows, [{ id: retained }]);
  assert.deepEqual((await db.query("select text_id from public.research_evidence_passages")).rows, [{ text_id: retained }]);
  assert.deepEqual((await db.query("select id from public.research_claim_assessments")).rows, [{ id: id(28) }]);
  const rows = (await db.query<Record<string, unknown>>(markers)).rows;
  assert.equal(rows.length, 1);
  // An allowlist prevents storing the deleted quote, reviewer notes, text IDs or fingerprints here.
  const { id: marker, removed_at, ...location } = rows[0];
  assert.ok(marker && removed_at);
  assert.deepEqual(location, { owner_id: owner, project_id: project, source_id: source, draft_version: 0,
    paragraph_no: 0, span_start: 0, span_end: claim.length, requires_reviewer: false });
  await assert.rejects(remove(owner), { code: "42501" });
  await assert.rejects(db.query("delete from public.research_claim_reassessments"), { code: "42501" });
  await db.exec("reset role; set role anon");
  await assert.rejects(db.query(markers), { code: "42501" });
  await db.exec("reset role");
  // Removing the parent must also cascade through the other still-linked assessment.
  await db.query("delete from public.research_projects where id=$1", [project]);
  assert.deepEqual((await db.query(markers)).rows, []);
});

test("account deletion cleans pending reassessments and live checks without granting Auth access to research data", async (t) => {
  const { db, owner, other, retained } = await reviewWithRemovedEvidence(t);
  const markers = "select source_id from public.research_claim_reassessments";
  const checks = "select text_id from public.research_claim_assessments";
  assert.equal((await db.query(markers)).rows.length, 1);
  assert.deepEqual((await db.query(checks)).rows, [{ text_id: retained }]);
  await db.exec("reset role");
  const rights = await db.query(`select
    has_table_privilege('service_role', 'public.research_claim_reassessments', 'INSERT') as can_insert,
    has_function_privilege('service_role', 'penpal_internal.remember_removed_claim_check()', 'EXECUTE') as can_execute`);
  assert.deepEqual(rights.rows, [{ can_insert: false, can_execute: false }]);
  await db.exec(`create role fixture_auth_admin;
    grant usage on schema auth to fixture_auth_admin;
    grant select (id) on auth.users to fixture_auth_admin;
    grant delete on auth.users to fixture_auth_admin;
    set role fixture_auth_admin;`);
  await assert.rejects(db.query(markers), { code: "42501" });
  await assert.rejects(db.query(checks), { code: "42501" });
  await assert.rejects(db.query("select id from public.research_sources"), { code: "42501" });
  await assert.rejects(db.query("insert into public.research_claim_reassessments default values"), { code: "42501" });
  await db.query("delete from auth.users where id=$1", [owner]);
  await db.exec("reset role");
  assert.deepEqual((await db.query("select id from auth.users")).rows, [{ id: other }]);
  assert.deepEqual((await db.query("select id from public.research_projects")).rows, []);
  assert.deepEqual((await db.query("select id from public.research_source_texts")).rows, []);
  assert.deepEqual((await db.query(checks)).rows, []);
  assert.deepEqual((await db.query(markers)).rows, []);
});

test("review decisions are private, version checked and idempotent", async (t) => {
  const db = await reviewDatabase(t);
  const owner = id(11), other = id(12), project = id(13);
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  await db.exec("set role service_role");
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version)
    values ($1,$2,'Review study','masters','proposal','research-discovery-v1')`, [project, owner]);
  const update = async (who: string, draftVersion: number, version: number, state: string) => (await db.query<{
    result: { status: string; decision?: { version: number; state: string } };
  }>("select public.save_research_review_decision($1,$2,$3,$4,$5,$6,$7) as result",
    [who, project, draftVersion, "a".repeat(64), version, state, "Checked the record."])).rows[0].result;
  assert.equal((await update(other, 0, 0, "acknowledged")).status, "not-found");
  assert.equal((await update(owner, 1, 0, "acknowledged")).status, "conflict");
  const first = await update(owner, 0, 0, "acknowledged");
  assert.equal(first.decision?.version, 1);
  assert.deepEqual(await update(owner, 0, 0, "acknowledged"), first);
  assert.equal((await update(owner, 0, 0, "resolved")).status, "conflict");
  assert.equal((await update(owner, 0, 1, "resolved")).decision?.state, "resolved");
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.deepEqual((await db.query("select finding_key from public.research_review_decisions")).rows, []);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await db.query("select state,version,draft_version from public.research_review_decisions")).rows,
    [{ state: "resolved", version: 2, draft_version: 0 }]);
  await assert.rejects(update(owner, 0, 2, "open"), { code: "42501" });
});
