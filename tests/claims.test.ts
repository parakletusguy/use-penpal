import assert from "node:assert/strict";
import type { ModelUsageGuard } from "../lib/model-budget.ts";
import test from "node:test";
import { assessClaimEvidence } from "../lib/claim-provider.ts";
import { claimConsent, metadataOnlyConsent, matchesClaimResponse, confirmClaimReview, type ClaimAssessment, claimRequest, indexClaimParagraphs, locateClaim, readClaimSpan } from "../lib/claims.ts";
import type { Draft } from "../lib/workflow.ts";

const fixtureBudget: ModelUsageGuard = (_model, _estimate, execute) => execute(() => undefined);

const sourceId = "a588bf27-cab7-4d69-8fd9-9b641e12cc55";
const id = "ce72b3bc-1e95-4908-9742-b430d5c311d5";
const claim = "Credit access increased rural household savings.";
const association = "Credit access and household savings were positively associated.";

test("the claim span binds to exact draft text and a citation from its paragraph", () => {
  const prefix = "Earlier context.";
  const draft: Draft = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: prefix }, { type: "citation", attrs: { sourceId } }, { type: "hardBreak" },
    { type: "text", text: claim, marks: [{ type: "italic" }] },
  ] }, { type: "paragraph", content: [{ type: "text", text: "Conclusions appear here." }] }] };
  const from = prefix.length + 2;
  const span = { paragraph: 0, from, to: from + claim.length };
  assert.deepEqual(readClaimSpan(draft, span), { text: claim, sources: [sourceId] });
  assert.equal(readClaimSpan(draft, { ...span, from: prefix.length }), null);
  assert.deepEqual(readClaimSpan(draft, { paragraph: 1, from: 0, to: 23 })?.sources, []);
  const assess = { action: "assess", id, sourceId, draftVersion: 2, span, passage: null };
  assert.equal(claimRequest.safeParse(assess).success, false);
  assert.equal(claimRequest.safeParse({ ...assess, consent: "claim-evidence-v1" }).success, true);
  const metadataOnly = { ...assess, consent: "claim-metadata-only-v1" };
  assert.equal(claimRequest.safeParse(metadataOnly).success, true);
  assert.equal(claimRequest.safeParse({ ...metadataOnly, passage: { text_id: id, passage_no: 1 } }).success, false);
  assert.equal(claimRequest.safeParse({ ...assess, consent: "claim-evidence-v1", span: { ...span, to: 0 } }).success, false);
});

test("an interrupted claim lookup requires the same exact evidence and valid request shape", () => {
  const lookup = { action: "lookup", id, sourceId, draftVersion: 2, span: { paragraph: 0, from: 1, to: 13 },
    passage: { text_id: id, passage_no: 1 }, consent: "claim-evidence-v1" };
  assert.deepEqual(claimRequest.parse(lookup), lookup);
  for (const change of [{ consent: "claim-metadata-only-v1" }, { id: "unknown" }, { span: { ...lookup.span, to: 1 } },
    { claim: "do not send" }, { action: "retry" }]) {
    assert.equal(claimRequest.safeParse({ ...lookup, ...change }).success, false);
  }
});

test("saved checks select only the original trimmed occurrence in the same revision", () => {
  const prefix = "🧪 Trial. " + claim;
  const draft: Draft = { type: "doc", content: [
    { type: "sectionHeading", attrs: { id: "results", level: 1, title: "Results" } },
    { type: "paragraph" },
    { type: "paragraph", content: [
      { type: "text", text: prefix }, { type: "citation", attrs: { sourceId } }, { type: "hardBreak" },
      { type: "text", text: "  Credit ", marks: [{ type: "bold" }] }, { type: "text", text: claim.slice(7) + " " },
    ] },
  ] };
  const index = indexClaimParagraphs(draft);
  const from = prefix.length + 4;
  const check = { claim, source_id: sourceId, draft_version: 2, paragraph_no: 1,
    span_start: from - 2, span_end: from + claim.length + 1 };
  const result = locateClaim(index, check, 2);
  assert.deepEqual(result, { count: 1, cited: true, span: { paragraph: 1, from, to: from + claim.length } });
  assert.deepEqual(readClaimSpan(draft, result!.span), { text: claim, sources: [sourceId] });
  assert.equal(locateClaim(index, { ...check, span_start: from + 1 }, 2), null);
  assert.equal(locateClaim(index, { ...check, paragraph_no: 0 }, 2), null);
});

test("later revisions identify every exact occurrence and flag changed citations without moving the assessment", () => {
  const check = { claim, source_id: sourceId, draft_version: 2, paragraph_no: 0, span_start: 0, span_end: claim.length };
  const draft: Draft = { type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: association }, { type: "citation", attrs: { sourceId } }] },
    { type: "paragraph", content: [{ type: "text", text: claim + " " + claim }, { type: "citation", attrs: { sourceId: id } }] },
    { type: "paragraph", content: [{ type: "citation", attrs: { sourceId } }, { type: "text", text: claim }] },
  ] };
  const index = indexClaimParagraphs(draft);
  assert.equal(locateClaim(index, check, 2), null);
  assert.deepEqual(locateClaim(index, check, 3), { count: 3, cited: false, span: { paragraph: 1, from: 0, to: claim.length } });
  assert.deepEqual(locateClaim(index, check, 3, 1), { count: 3, cited: false,
    span: { paragraph: 1, from: claim.length + 1, to: 2 * claim.length + 1 } });
  assert.deepEqual(locateClaim(index, check, null, 2), { count: 3, cited: true,
    span: { paragraph: 2, from: 1, to: claim.length + 1 } });
  assert.equal(locateClaim(index, check, 3, 3), null);
  assert.equal(check.paragraph_no, 0);
});

test("wording lookup never stitches across citations or paragraphs or treats paraphrases as exact", () => {
  const draft: Draft = { type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: claim.slice(0, 7) },
      { type: "citation", attrs: { sourceId } }, { type: "text", text: claim.slice(7) }] },
    { type: "paragraph", content: [{ type: "text", text: claim.slice(0, 7) }] },
    { type: "paragraph", content: [{ type: "text", text: claim.slice(7) }] },
    { type: "paragraph", content: [{ type: "text", text: association }] },
  ] };
  const check = { claim, source_id: sourceId, draft_version: 2, paragraph_no: 0, span_start: 0, span_end: claim.length };
  assert.equal(locateClaim(indexClaimParagraphs(draft), check, 3), null);
});

test("claim assessment distinguishes association, contradiction and lack of evidence without accepting ungrounded quotes", async (t) => {
  const answers = [
    { reason: "association-only", quote: association },
    { reason: "insufficient", quote: null },
    { reason: "contradicts", quote: association },
    { reason: "insufficient", quote: "A sentence that is absent from the source." },
    { reason: "match", quote: null },
    { reason: "match", quote: "Savings increased by 25 percent." },
  ];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    assert.equal(init.redirect, "error");
    assert.equal(request.text.format.name, "claim_support");
    assert.deepEqual(request.tools, []);
    assert.equal(request.store, false);
    const input = JSON.parse(request.input);
    assert.equal(input.evidence, association);
    assert.equal(input.claim, claim);
    return Response.json({
      model: request.model, status: "completed", output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(answers.shift()) }] }],
    });
  });
  const run = () => assessClaimEvidence("fixture-key", claim, association, "excerpt", new AbortController().signal, fixtureBudget);
  const partial = await run();
  assert.equal(partial.status, "partial");
  assert.equal(partial.excerpt, association);
  assert.match(partial.rationale, /association/);
  const insufficient = await run();
  assert.equal(insufficient.status, "unsupported");
  assert.equal(insufficient.excerpt, null, "Do not substitute the opening of the source for a missing quote");
  const contradiction = await run();
  assert.equal(contradiction.status, "unsupported");
  assert.equal(contradiction.excerpt, association);
  await assert.rejects(run, /did not return a quote/);
  await assert.rejects(run, /did not return a quote/);
  await assert.rejects(run, /did not return a quote/);
});

test("a grounded claim needs one completed assistant answer without tool requests", async (t) => {
  const answer = {
    type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: JSON.stringify({ reason: "match", quote: association }) }],
  };
  const invalid = [
    [{ type: "function_call", name: "unexpected" }, answer],
    [answer, { type: "web_search_call" }],
    [answer, { type: "message", role: "assistant", status: "completed", content: [] }],
    [{ ...answer, role: "user" }],
    [{ ...answer, status: "incomplete" }],
    [{ ...answer, content: [...answer.content, { type: "refusal" }] }],
    [{ type: "reasoning", status: "incomplete" }, answer],
  ];
  let output: unknown = [];
  t.mock.method(globalThis, "fetch", async () => Response.json({ model: "gpt-6.1-terra", status: "completed", output }));
  const run = () => assessClaimEvidence("fixture-key", association, association, "excerpt", new AbortController().signal, fixtureBudget);
  for (output of invalid) await assert.rejects(run, /Incomplete evidence response/);
  output = [{ type: "reasoning", summary: [] }, answer];
  assert.equal((await run()).status, "supported");
});

test("a claim response must identify the selected wording, source, revision and passage", () => {
  const request = { id, sourceId, draftVersion: 3, span: { paragraph: 1, from: 0, to: claim.length },
    passage: { text_id: id, passage_no: 2 }, consent: claimConsent } as const;
  const check: ClaimAssessment = { id, source_id: sourceId, draft_version: 3, paragraph_no: 1,
    span_start: 0, span_end: claim.length, claim, evidence_access: "excerpt", status: "partial",
    model: "fixture", excerpt: "Credit access", rationale: "Partial", assessment_version: "v1",
    text_id: id, passage_no: 2, reviewer_note: null, reviewer_status: null, created_at: "2027-01-02", review_version: 0 };
  const changes: Partial<ClaimAssessment>[] = [
    { id: sourceId }, { source_id: id }, { draft_version: 4 }, { paragraph_no: 0 }, { claim: association },
    { span_start: 1 }, { span_end: 2 }, { text_id: sourceId }, { passage_no: 1 },
    { evidence_access: "abstract" }, { model: " " }, { model: null }, { status: "not-assessed" },
  ];
  assert.equal(matchesClaimResponse(check, request, claim), true);
  assert.equal(matchesClaimResponse({ ...check, evidence_access: "full-text" }, request, claim), true);
  assert.equal(matchesClaimResponse(null, request, claim), false);
  for (const change of changes) assert.equal(matchesClaimResponse({ ...check, ...change }, request, claim), false);

  const abstract: ClaimAssessment = { ...check, evidence_access: "abstract", text_id: null, passage_no: null };
  const metadata: ClaimAssessment = { ...abstract, evidence_access: "metadata-only", status: "not-assessed", model: null, excerpt: null };
  const readAbstract = { ...request, passage: null };
  const saveOnly = { ...readAbstract, consent: metadataOnlyConsent } as const;
  assert.equal(matchesClaimResponse(abstract, readAbstract, claim), true);
  assert.equal(matchesClaimResponse(metadata, saveOnly, claim), true);
  assert.equal(matchesClaimResponse(abstract, saveOnly, claim), false);
  assert.equal(matchesClaimResponse(metadata, readAbstract, claim), false);
  assert.equal(matchesClaimResponse({ ...metadata, status: "supported" }, saveOnly, claim), false);
  assert.equal(matchesClaimResponse({ ...metadata, model: "fixture" }, saveOnly, claim), false);
});

test("a recovered decision must match the claim, source, revision, next version and exact edits", () => {
  const original: ClaimAssessment = { id, source_id: sourceId, draft_version: 3, paragraph_no: 1,
    span_start: 0, span_end: claim.length, claim, evidence_access: "abstract", status: "partial",
    model: null, excerpt: null, rationale: "Original", assessment_version: "v1", text_id: null, passage_no: null,
    reviewer_note: null, reviewer_status: null, created_at: "2026-12-29", review_version: 2 };
  const expected = { ...original, reviewer_status: "unsupported", reviewer_note: "Association only", review_version: 3 };
  const confirm = (value: unknown) => confirmClaimReview(original, "unsupported", " Association only ", value);
  assert.deepEqual(confirm({ ...expected, rationale: "Unexpected" }), expected);
  for (const change of [{ id: sourceId }, { source_id: id }, { draft_version: 4 }, { review_version: 2 },
    { review_version: 4 }, { reviewer_status: "supported" }, { reviewer_note: "Another decision" }]) {
    assert.equal(confirm({ ...expected, ...change }), null);
  }
  assert.equal(confirm(null), null);
});
