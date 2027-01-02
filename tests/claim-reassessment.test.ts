import assert from "node:assert/strict";
import test from "node:test";
import { groupReassessments, reassessmentIndex, savedClaimPanel, type RemovalMarker } from "../lib/claim-reassessment.ts";
import { validClaimText, type ClaimAssessment } from "../lib/claims.ts";
import { reviewManuscript } from "../lib/manuscript-review.ts";
import { startingProfile } from "../lib/research-profile.ts";
import { findRecheck, requestedRecheck, reviewRecheckPath } from "../lib/review-model.ts";
import type { Draft, SavedSource } from "../lib/workflow.ts";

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

test("a saved replacement awaiting a person reopens even outside recent history", () => {
  const pending = reassessmentIndex(original, 4, [fresh])({ ...marker, requires_reviewer: true }, original);
  const recent = Array.from({ length: 50 }, (_, i) => ({ ...fresh, id: "older-" + i, draft_version: 3 }));
  const { assessments, reassessments } = savedClaimPanel(original, 4, recent, [fresh], pending);
  assert.equal(assessments.length, 51);
  assert.equal(assessments.at(-1), fresh);
  assert.equal(reassessments[0].reviewId, fresh.id);
  assert.equal(Object.hasOwn(pending[0], "reviewId"), false);
  assert.equal(savedClaimPanel(original, 4, [fresh], [fresh], pending).assessments.length, 1);
  assert.equal(savedClaimPanel(original, 4, [], [fresh], []).reassessments.length, 0);
});

test("resuming requires the exact cited occurrence and every outstanding removal", () => {
  const pending = reassessmentIndex(original, 4, [])({ ...marker, requires_reviewer: true }, original);
  const second = prefix.length + text.length + 2;
  for (const change of [
    { draft_version: 3 }, { claim: "Other text" }, { source_id: other }, { evidence_access: "metadata-only" },
    { reassesses: [] }, { reassesses: [other] }, { reviewer_status: "partial" }, { review_version: 1 },
    { span_start: second, span_end: second + text.length },
  ] as Partial<ClaimAssessment>[]) {
    const result = savedClaimPanel(original, 4, [], [{ ...fresh, ...change }], pending);
    assert.equal(result.reassessments[0].reviewId, undefined);
    assert.deepEqual(result.assessments, []);
  }
  const both = [...pending, { ...pending[0], id: other }];
  assert.equal(savedClaimPanel(original, 4, [], [fresh], both).reassessments[0].reviewId, undefined);
  const bound = { ...fresh, span_start: prefix.length - 1, reassesses: [other, marker.id] };
  assert.equal(savedClaimPanel(original, 4, [], [bound], both).reassessments[0].reviewId, fresh.id);
  const decision = { ...bound, id: other, reviewer_status: "unsupported" as const, review_version: 1 };
  assert.equal(savedClaimPanel(original, 4, [], [decision, bound], both).reassessments[0].reviewId, undefined);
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

test("review links locate the exact saved check and ignore stale or invalid destinations", () => {
  const pending = reassessmentIndex(original, 8, [])(marker, original);
  const record: SavedSource = { id: source, title: "Private report", authors: ["Test Author"], year: 2026, doi: null,
    workId: null, provider: "manual", manualType: "report", publication: "Test group", abstract: null, url: null,
    retrievedAt: "2026-12-05T00:00:00Z", reference: null, verification: "unresolved", verifiedAt: null };
  const { findings } = reviewManuscript(original, startingProfile("Attendance"), "proposal", [record], [], [], [],
    { version: 8, earlier: [], rechecks: [], pending });
  const checks = findings.filter(item => item.reassessment);
  assert.equal(checks.length, 2);
  for (const finding of checks) {
    const entry = pending.find(item => item.span_start === finding.reassessmentSpan?.from)!;
    const link = reviewRecheckPath(other, finding, 8);
    assert.equal(link, `/app/projects/${other}?view=write&recheck=8.1.${source}.${entry.span_start}.${entry.span_end}`);
    const target = requestedRecheck(new URL(link, "https://example.com").searchParams.get("recheck"));
    assert.ok(target);
    const elsewhere = [{ ...entry, source_id: other }, { ...entry, paragraph_no: 1 }, ...pending.filter(item => item !== entry)];
    assert.equal(findRecheck(target, 8, [...elsewhere, entry]), entry);
    assert.equal(findRecheck(target, 8, elsewhere), undefined);
    assert.equal(findRecheck(target, null, pending), undefined);
    assert.equal(findRecheck(target, 9, pending), undefined);
    assert.equal(reviewRecheckPath(other, { ...finding, source: undefined }, 8), undefined);
    assert.equal(requestedRecheck([target, target]), undefined);
    assert.equal(requestedRecheck(target + "&claim=words"), undefined);
  }
});

test("an unrelated save cannot drop a selection that began or ended inside a word", () => {
  const partial = { ...marker, span_start: prefix.length + 1, span_end: prefix.length + text.length - 2 };
  const changed: Draft = { type: "doc", content: [
    paragraph("Other findings."), paragraph(prefix + text), paragraph("Post" + text + "s"),
    paragraph(text, other),
  ] };
  const single = reassessmentIndex(changed, 5, [])(partial, original);
  assert.deepEqual(single.map(item => [item.paragraph_no, item.span_start, item.span_end, item.claim]),
    [[1, partial.span_start, partial.span_end, text.slice(1, -2)]]);
  const checked = { ...fresh, ...single[0], id: fresh.id };
  assert.deepEqual(reassessmentIndex(changed, 5, [checked])(partial, original), []);
  assert.deepEqual(reassessmentIndex(changed, 5, [])(marker, original).map(item => item.paragraph_no), [1]);
});

test("spacing changes preserve the exact editor offsets for each current cited occurrence", () => {
  const reformatted = text.replace(" reported ", "\u00a0reported\n  ");
  const lead = "🧪  Findings. ";
  const changed: Draft = { type: "doc", content: [
    paragraph(lead + reformatted + ".  " + text), paragraph(reformatted, other),
    { type: "paragraph", content: [{ type: "text", text: "Students " }, { type: "citation", attrs: { sourceId: source } },
      { type: "text", text: " reported higher attendance" }] },
  ] };
  const pending = reassessmentIndex(changed, 5, [])(marker, original);
  const second = lead.length + reformatted.length + 3;
  assert.deepEqual(pending.map(item => [item.span_start, item.span_end, item.claim]),
    [[lead.length, lead.length + reformatted.length, reformatted], [second, second + text.length, text]]);
  const checked = { ...fresh, draft_version: 5, span_start: lead.length, span_end: lead.length + reformatted.length };
  assert.deepEqual(reassessmentIndex(changed, 5, [checked])(marker, original), pending);
  assert.deepEqual(reassessmentIndex(changed, 5, [{ ...checked, claim: reformatted }])(marker, original), pending.slice(1));
  const previouslySpaced = { type: "doc" as const, content: [paragraph(reformatted)] };
  const earlier = { ...marker, span_start: 0, span_end: reformatted.length };
  assert.equal(reassessmentIndex(original, 6, [])(earlier, previouslySpaced).length, 2);
});

test("a reflowed claim outside the selection limits remains blocked until edited", () => {
  const long = "A".repeat(598);
  for (const [before, after] of [["AAA  BBB", "AAA BBB"], [long + " B", long + "  B"]]) {
    const earlier = { ...marker, span_start: 0, span_end: before.length };
    const saved: Draft = { type: "doc", content: [paragraph(before)] };
    const edited: Draft = { type: "doc", content: [paragraph(after)] };
    const pending = reassessmentIndex(edited, 5, [])(earlier, saved);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].claim, after);
    assert.equal(validClaimText(before), true);
    assert.equal(validClaimText(pending[0].claim), false);
  }
});
