import assert from "node:assert/strict";
import test from "node:test";
import { reviewManuscript } from "../lib/manuscript-review.ts";
import { startingProfile } from "../lib/research-profile.ts";
import { confirmedReviewDecision, reviewDecisionLabel, type ReviewDecision, type ReviewFinding, type ReviewReport } from "../lib/review-model.ts";
import { reviewQueue } from "../lib/review-queue.ts";
import { csvLine } from "../lib/spreadsheet-csv.ts";
import type { Draft } from "../lib/workflow.ts";

const all = { filter: "all", decisionFilter: "", category: "", section: "" } as const;
const decision = (key: string, state: ReviewDecision["state"]): ReviewDecision =>
  ({ finding_key: key, state, note: "Private decision", updated_at: "2026-12-22T00:00:00Z", version: 1 });
const finding = (key: string, severity: ReviewFinding["severity"]): ReviewFinding =>
  ({ key, title: key + " finding", severity, category: "evidence", fix: "Review the source.", rationale: "Private reasoning" });

test("a cross-chapter discrepancy is actionable from either section, once, with both paragraph locators", () => {
  const draft: Draft = { type: "doc", content: [
    { type: "sectionHeading", attrs: { level: 1, id: "methods", title: "Methods" } },
    { type: "paragraph", content: [{ type: "text", text: "Sample size: 120" }] },
    { type: "sectionHeading", attrs: { level: 1, id: "results", title: "Results" } },
    { type: "paragraph", content: [{ type: "text", text: "Sample size: 98" }] },
  ] };
  const result = reviewManuscript(draft, startingProfile("Samples"), "proposal", [], [], []);
  const report = { ...result, findings: result.findings.filter(item => item.category === "consistency"),
    decisions: [], version: 7, profileVersion: 3 };
  assert.equal(report.findings.length, 1);
  for (const section of ["", "methods", "results"]) {
    const queue = reviewQueue(report, { ...all, section });
    assert.equal(queue.sections.get("methods"), "Methods");
    assert.equal(queue.sections.get("results"), "Results");
    assert.equal(queue.visible.length, 1);
    const list = queue.correctionList("Cohort");
    assert.equal(list.length, 2);
    assert.deepEqual(list[1].slice(0, 4), ["Cohort", 8, 3, "Sample size differs across chapters"]);
    assert.deepEqual(list[1].slice(8, 12), ["Results", 2, "Methods", 1]);
    assert.equal(list[1][14], report.findings[0].fix);
    assert.doesNotMatch(csvLine(list[1]), /Sample size: 120|Sample size: 98/);
  }
  assert.equal(reviewQueue(report, { ...all, section: "discussion" }).visible.length, 0);
});

test("a filtered correction list keeps acknowledged critical issues and reports blockers outside the view", () => {
  const report: ReviewReport = {
    findings: [
      { ...finding("a", "critical"), source: { id: "private-id", title: "=Source()" },
        claim: { ordinal: 3, passage_no: 2, evidence_access: "excerpt", text_id: "private-text", source_id: "private-id",
          id: "private-claim", review_version: 1, span_start: 0, span_end: 20 } },
      finding("b", "major"), finding("c", "major"), finding("d", "suggestion"),
    ],
    decisions: [decision("a", "acknowledged"), decision("b", "acknowledged"), decision("d", "resolved")],
    version: 0, profileVersion: 1, limited: true,
  };
  const queue = reviewQueue(report, { ...all, decisionFilter: "acknowledged" });
  assert.equal(queue.blocking, 2);
  assert.equal(queue.hidden, 1);
  assert.equal(queue.pendingCount, 2);
  const [header, first, second] = queue.correctionList("@Project");
  assert.equal(header.length, first.length);
  assert.deepEqual(first.slice(6, 9), ["acknowledged", true, "Whole manuscript"]);
  assert.equal(second[7], false);
  assert.equal(first[13], "Claim check 3 · Excerpt supplied · Passage 2");
  assert.deepEqual(first.slice(15), [1, 1, true]);
  assert.doesNotMatch(csvLine(first), /private/i);
  assert.match(csvLine(first), /'@Project/);
  assert.match(csvLine(first), /'=Source/);
  assert.equal(reviewQueue(report, all).pendingCount, 3);
  assert.deepEqual(reviewQueue(report, { ...all, decisionFilter: "resolved" }).correctionList("Test"), []);
  assert.deepEqual(reviewQueue(undefined, all).correctionList("Test"), []);
});

test("an invalid resolved decision never hides a critical finding from the correction list", () => {
  const report = { findings: [finding("a", "critical")], decisions: [decision("a", "resolved")],
    version: 4, profileVersion: 1, limited: false };
  const queue = reviewQueue(report, { ...all, filter: "blocking", decisionFilter: "open" });
  assert.equal(queue.resolved, 0);
  assert.deepEqual(queue.correctionList("Report")[1].slice(6, 8), ["open", true]);
});

test("review announcements distinguish incomplete coverage from a clear revision, independent of filters", () => {
  const report: ReviewReport = { version: 4, profileVersion: 1, limited: true, findings: [], decisions: [] };
  assert.equal(reviewQueue(undefined, all).summary, "");
  const incomplete = reviewQueue(report, all).summary;
  assert.match(incomplete, /Review incomplete.*Revision 5.*checks that finished/);
  assert.doesNotMatch(incomplete, /no issues/i);
  assert.match(reviewQueue({ ...report, limited: false }, all).summary, /Revision 5.*no issues/);
  const filtered = reviewQueue({ ...report, findings: [finding("a", "critical"), finding("b", "major")],
    decisions: [decision("b", "resolved")] }, { ...all, filter: "suggestion" });
  assert.equal(filtered.visible.length, 0);
  assert.match(filtered.summary, /Review incomplete.*Revision 5.*1 critical · 0 to review · 1 resolved/);
  assert.doesNotMatch(filtered.summary, /Private/);
});

test("review actions distinguish repeated findings without reading excerpts or notes", () => {
  const item = { ...finding("a", "major"), location: { section: null, paragraph: 3, excerpt: "Private excerpt" } };
  assert.equal(reviewDecisionLabel(item, 2), "for finding 2 in paragraph 3 · a finding");
  assert.notEqual(reviewDecisionLabel(item, 2), reviewDecisionLabel(item, 3));
  assert.equal(reviewDecisionLabel(finding("b", "critical"), 1), "for finding 1 · b finding");
});

test("saving a review decision requires confirmation for this finding, note, status and next version", () => {
  const saved = { ...decision("a".repeat(64), "acknowledged"), version: 3 };
  const input = { draftVersion: 7, findingKey: saved.finding_key, state: saved.state, note: "  " + saved.note + " ", version: 2 };
  const receipt = { status: "saved", decision: saved };
  assert.deepEqual(confirmedReviewDecision(receipt, input), saved);
  for (const change of [{ version: 2 }, { version: 4 }, { state: "open" }, { finding_key: "b".repeat(64) }, { note: "" }]) {
    assert.equal(confirmedReviewDecision({ ...receipt, decision: { ...saved, ...change } }, input), null);
  }
  for (const invalid of [null, {}, { status: "saved" }, { ...receipt, status: "conflict" }]) {
    assert.equal(confirmedReviewDecision(invalid, input), null);
  }
});
