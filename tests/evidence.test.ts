import assert from "node:assert/strict";
import test from "node:test";
import { embeddingDimensions, requestEmbeddings } from "../lib/embedding-provider.ts";
import { rankEvidence } from "../lib/evidence-ranking.ts";
import { matrixRequest } from "../lib/matrix-fields.ts";
import { extractMatrixQuote, matrixExtractionModel } from "../lib/matrix-extraction-provider.ts";
import { evidenceSearchInput, type EvidenceResult } from "../lib/workflow.ts";

test("matrix edits distinguish recorded details from explicit unknowns", () => {
  const base = {
    action: "save-field", sourceId: "a588bf27-cab7-4d69-8fd9-9b641e12cc55", field: "sample", version: 0,
  };
  const passage = { text_id: "ce72b3bc-1e95-4908-9742-b430d5c311d5", passage_no: 2 };
  assert.equal(matrixRequest.safeParse({ ...base, status: "recorded", detail: "Sixty households", passage }).success, true);
  assert.equal(matrixRequest.safeParse({ ...base, status: "not-reported", detail: null, passage: null }).success, true);
  assert.equal(matrixRequest.safeParse({ ...base, status: "not-reported", detail: "Sixty households", passage }).success, false);
  assert.equal(matrixRequest.safeParse({ ...base, status: "recorded", detail: "  ", passage: null }).success, false);
  assert.equal(matrixRequest.safeParse({ ...base, status: "recorded", detail: "Sixty households", passage: { ...passage, passage_no: 0 } }).success, false);
});

test("matrix extraction requires per-request consent and accepts only exact quotes from its allowed passages", async (t) => {
  const request = { action: "suggest-field", sourceId: "a588bf27-cab7-4d69-8fd9-9b641e12cc55", field: "findings" };
  assert.equal(matrixRequest.safeParse(request).success, false);
  assert.equal(matrixRequest.safeParse({ ...request, consent: "matrix-openai-v1" }).success, true);
  const allowed = ["The methods were outlined.", "Most households relied on informal credit."];
  const answers = [
    { passage: 2, quote: "Most households relied on informal credit." },
    { passage: null, quote: null },
    { passage: 1, quote: "Most households relied on informal credit." },
    { passage: 2, quote: "Households relied on formal credit." },
    { passage: 3, quote: "Most households relied on informal credit." },
  ];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(body.model, matrixExtractionModel);
    assert.equal(body.store, false);
    assert.deepEqual(body.tools, []);
    assert.deepEqual(JSON.parse(body.input).passages.map(({ text }: { text: string }) => text), allowed);
    return Response.json({
      status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answers.shift()) }] }],
      usage: { total_tokens: 31 },
    });
  });
  const extract = () => extractMatrixQuote("test-only", "findings", allowed, new AbortController().signal);
  assert.deepEqual(await extract(), { excerpt: { index: 1, quote: allowed[1] }, tokens: 31 });
  assert.deepEqual(await extract(), { excerpt: null, tokens: 31 });
  await assert.rejects(extract, /not in the selected passage/);
  await assert.rejects(extract, /not in the selected passage/);
  await assert.rejects(extract, /not in the selected passage/);
});

test("semantic evidence search requires an explicit boolean and combines rankings without duplicating passages", () => {
  assert.equal(evidenceSearchInput.parse({ query: "access" }).includeMeaning, undefined);
  assert.equal(evidenceSearchInput.safeParse({ query: "access", includeMeaning: "true" }).success, false);
  const common: EvidenceResult = {
    source_id: "source", text_id: "text", title: "Credit study", locator: "Results", passage_no: 1,
    kind: "excerpt", body: "Loan access was surveyed.",
  };
  const keyword = { ...common, passage_no: 2, body: "Reported access varied." };
  const meaning = { ...common, passage_no: 3, body: "Smallholders struggled to secure loans." };
  const results = rankEvidence([keyword, common], [meaning, common]);
  assert.deepEqual(results.map(({ passage_no, match }) => [passage_no, match]), [[1, "both"], [2, "keyword"], [3, "meaning"]]);
  assert.equal(results[0].body, common.body);
});

test("OpenAI embeddings are aligned by their response index and malformed vectors fail closed", async (t) => {
  const vector = (first: number) => [first, ...Array<number>(embeddingDimensions - 1).fill(0)];
  const model = "text-embedding-3-small";
  const fixtures = [
    { model, data: [{ index: 1, embedding: vector(2) }, { index: 0, embedding: vector(1) }], usage: { total_tokens: 19 } },
    { model, data: [{ index: 0, embedding: vector(2) }, { index: 0, embedding: vector(1) }] },
    { model, data: [{ index: 0, embedding: [1] }, { index: 1, embedding: vector(1) }] },
  ];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.openai.com/v1/embeddings");
    assert.equal(init.cache, "no-store");
    assert.deepEqual(JSON.parse(String(init.body)).input, ["Search phrase", "Saved passage"]);
    return Response.json(fixtures.shift());
  });
  const fetchBatch = () => requestEmbeddings("local-fixture", ["Search phrase", "Saved passage"], new AbortController().signal);
  assert.deepEqual(await fetchBatch(), { vectors: [JSON.stringify(vector(1)), JSON.stringify(vector(2))], tokens: 19 });
  await assert.rejects(fetchBatch, /Invalid embedding response/);
  await assert.rejects(fetchBatch, /Invalid embedding response/);
});
