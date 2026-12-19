import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import type { ClaimAssessment } from "../lib/claims.ts";
import { assessExportReadiness } from "../lib/export-readiness.ts";
import { reviewManuscript } from "../lib/manuscript-review.ts";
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
});

test("review decisions are private, version checked and idempotent", async (t) => {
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
