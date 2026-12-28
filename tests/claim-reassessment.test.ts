import assert from "node:assert/strict";
import test from "node:test";
import { groupReassessments, reassessmentIndex, type RemovalMarker } from "../lib/claim-reassessment.ts";
import type { ClaimAssessment } from "../lib/claims.ts";
import type { Draft } from "../lib/workflow.ts";

const source = "28000000-0000-4000-a000-000000000001";
const other = "28000000-0000-4000-a000-000000000002";
const text = "Students reported higher attendance";
const prefix = "📊 Findings. ";
const paragraph = (words: string, sourceId = source): Draft["content"][number] => ({
  type: "paragraph", content: [{ type: "text", text: words }, { type: "citation", attrs: { sourceId } }],
});
const original: Draft = { type: "doc", content: [paragraph(prefix + text + ". " + text)] };
const marker: RemovalMarker = {
  id: "28000000-0000-4000-a000-000000000003", draft_version: 4, source_id: source,
  paragraph_no: 0, span_start: prefix.length - 1, span_end: prefix.length + text.length, requires_reviewer: false,
};
const fresh: ClaimAssessment = {
  id: "28000000-0000-4000-a000-000000000004", reassesses: [marker.id], source_id: source,
  draft_version: 4, paragraph_no: 0, span_start: prefix.length, span_end: prefix.length + text.length,
  claim: text, text_id: null, passage_no: null, evidence_access: "abstract", status: "supported",
  rationale: "A new saved abstract supports this wording.", excerpt: text, model: "fixture",
  assessment_version: "claim-support-v1", reviewer_status: null, reviewer_note: null,
  review_version: 0, created_at: "2026-12-28T14:00:00Z",
};

test("only the correct reassessed occurrence can clear a removed passage check", () => {
  const pending = (change: Partial<ClaimAssessment>) =>
    reassessmentIndex(original, 4, [{ ...fresh, ...change }])(marker, original);
  assert.equal(pending({}).length, 0);
  assert.equal(pending({ span_start: prefix.length - 1 }).length, 0);
  const second = prefix.length + text.length + 2;
  for (const change of [
    { source_id: other }, { reassesses: [] }, { reassesses: [other] }, { draft_version: 3 },
    { span_start: second, span_end: second + text.length }, { claim: "Changed wording" },
    { status: "partial" }, { status: "unsupported" }, { reviewer_status: "not-assessed" },
    { reviewer_status: "unsupported" }, { evidence_access: "metadata-only" },
  ] as Partial<ClaimAssessment>[]) {
    assert.equal(pending(change).length, 1);
  }
  assert.equal(reassessmentIndex(original, 4, [fresh])({ ...marker, id: other }, original).length, 1);
  assert.throws(() => reassessmentIndex(original, 4, [])(marker, { type: "doc", content: [] }));
});

test("removed human decisions require new reviewer support even with positive model output", () => {
  const reviewed = { ...marker, id: other, requires_reviewer: true };
  const pending = reassessmentIndex(original, 4, []);
  const grouped = groupReassessments([...pending(marker, original), ...pending(reviewed, original)]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].requires_reviewer, true);
  assert.equal(grouped[0].span_start, prefix.length);
  const bound = { ...fresh, reassesses: [marker.id, reviewed.id] };
  assert.equal(reassessmentIndex(original, 4, [bound])(reviewed, original).length, 1);
  const confirmed = { ...bound, reviewer_status: "supported" as const, review_version: 1, reviewer_note: "Checked." };
  assert.equal(reassessmentIndex(original, 4, [confirmed])(reviewed, original).length, 0);
});

test("restored or moved wording follows the cited source and each repeated occurrence", () => {
  const moved: Draft = { type: "doc", content: [
    paragraph(text, other), paragraph(text + ". " + text), paragraph("A different conclusion."),
  ] };
  const required = reassessmentIndex(moved, 8, [])(marker, original);
  assert.deepEqual(required.map(item => [item.paragraph_no, item.span_start]), [[1, 0], [1, text.length + 2]]);
  const first = { ...fresh, draft_version: 8, paragraph_no: 1, span_start: 0, span_end: text.length };
  assert.deepEqual(reassessmentIndex(moved, 8, [first])(marker, original), required.slice(1));
  assert.deepEqual(reassessmentIndex({ type: "doc", content: [paragraph(text, other)] }, 9, [])(marker, original), []);
  assert.equal(reassessmentIndex(original, 10, [fresh])(marker, original).length, 2);
});
