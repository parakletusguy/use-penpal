import assert from "node:assert/strict";
import type { ModelUsageGuard } from "../lib/model-budget.ts";
import test from "node:test";
import { embeddingDimensions, requestEmbeddings } from "../lib/embedding-provider.ts";
import { rankEvidence } from "../lib/evidence-ranking.ts";
import { matrixRequest } from "../lib/matrix-fields.ts";
import { extractMatrixQuote } from "../lib/matrix-extraction-provider.ts";
import { evidenceWritingModel } from "../lib/openai-structured.ts";
import { extractSynthesis } from "../lib/synthesis-provider.ts";
import { selectSynthesisPassages, synthesisInput } from "../lib/synthesis.ts";
import { evidenceSearchInput, type EvidenceResult } from "../lib/workflow.ts";

const fixtureBudget: ModelUsageGuard = (_model, _estimate, execute) => execute(() => undefined);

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
    assert.equal(body.model, evidenceWritingModel);
    assert.equal(body.store, false);
    assert.deepEqual(body.tools, []);
    assert.deepEqual(JSON.parse(body.input).passages.map(({ text }: { text: string }) => text), allowed);
    return Response.json({
      model: evidenceWritingModel, status: "completed", output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(answers.shift()) }] }],
      usage: { total_tokens: 31 },
    });
  });
  const extract = () => extractMatrixQuote("test-only", "findings", allowed, new AbortController().signal, fixtureBudget);
  assert.deepEqual(await extract(), { excerpt: { index: 1, quote: allowed[1] }, tokens: 31 });
  assert.deepEqual(await extract(), { excerpt: null, tokens: 31 });
  await assert.rejects(extract, /not in the selected passage/);
  await assert.rejects(extract, /not in the selected passage/);
  await assert.rejects(extract, /not in the selected passage/);
});

test("synthesis samples distinct sources first and rejects invented quotes and passage IDs", async (t) => {
  const first: EvidenceResult = {
    source_id: "a588bf27-cab7-4d69-8fd9-9b641e12cc55", text_id: "ce72b3bc-1e95-4908-9742-b430d5c311d5",
    passage_no: 2, title: "Rural finance", locator: "Results, page 6", kind: "excerpt",
    body: "Credit was difficult to obtain for smallholder households.",
  };
  const second: EvidenceResult = {
    ...first,
    source_id: "fc4496e8-a5e0-4894-8af5-410289869d3e", text_id: "b394ee37-0381-49b3-bfd8-c4f12bded267",
    title: "Household finance", body: "Applicants without collateral were less likely to receive a loan.",
  };
  const third = { ...first, passage_no: 3 };
  assert.deepEqual(selectSynthesisPassages([first, third, second]), [first, second, third]);
  const ref = { text_id: first.text_id, passage_no: first.passage_no };
  const base = { action: "synthesise", query: "credit access", passages: [ref] };
  assert.equal(synthesisInput.safeParse(base).success, false);
  assert.equal(synthesisInput.safeParse({ ...base, consent: "evidence-synthesis-v1" }).success, true);
  assert.equal(synthesisInput.safeParse({ ...base, consent: "evidence-synthesis-v1", passages: [ref, ref] }).success, false);
  const theme = { theme: "barriers", followUp: "settings", excerpts: [
    { passage: 1, quote: first.body }, { passage: 2, quote: second.body },
  ] };
  const cases = [
    { themes: [theme] },
    { themes: [{ ...theme, excerpts: [{ passage: 2, quote: first.body }] }] },
    { themes: [{ ...theme, excerpts: [{ passage: 3, quote: first.body }] }] },
    { themes: [{ ...theme, followUp: "No other studies found" }] },
    { themes: [] },
  ];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(String(init.body));
    assert.equal(body.text.format.name, "thematic_synthesis");
    assert.equal(body.store, false);
    const { passages } = JSON.parse(body.input);
    assert.deepEqual(passages.map(({ text }: { text: string }) => text), [first.body, second.body]);
    return Response.json({ model: evidenceWritingModel, status: "completed",
      output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(cases.shift()) }] }] });
  });
  const run = () => extractSynthesis("fixture-key", "credit access", [first, second], new AbortController().signal, fixtureBudget);
  const result = await run();
  assert.equal(result.groups[0].followUp, "settings");
  assert.deepEqual(result.groups[0].excerpts.map(({ text_id, excerpt }) => [text_id, excerpt]),
    [[first.text_id, first.body], [second.text_id, second.body]]);
  await assert.rejects(run, /not in the selected passage/);
  await assert.rejects(run, /not in the selected passage/);
  await assert.rejects(run);
  assert.deepEqual((await run()).groups, []);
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

test("an unexpected embedding model cannot settle against the requested model's rates", async t => {
  const usage = { prompt_tokens: 18, total_tokens: 18 };
  t.mock.method(globalThis, "fetch", async () => Response.json({ model: "other", usage, data: [] }));
  const reports: unknown[] = [];
  const guard: ModelUsageGuard = (_model, _estimate, execute) => execute((report, breakdown) => reports.push({ report, breakdown }));
  await assert.rejects(requestEmbeddings("fixture", ["Passage"], new AbortController().signal, guard), /Invalid embedding/);
  assert.deepEqual(reports, [{ report: { outcome: "reported", units: 18 }, breakdown: undefined }]);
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
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.deepEqual(JSON.parse(String(init.body)).input, ["Search phrase", "Saved passage"]);
    return Response.json(fixtures.shift());
  });
  const fetchBatch = () => requestEmbeddings("local-fixture", ["Search phrase", "Saved passage"], new AbortController().signal, fixtureBudget);
  assert.deepEqual(await fetchBatch(), { vectors: [JSON.stringify(vector(1)), JSON.stringify(vector(2))], tokens: 19 });
  await assert.rejects(fetchBatch, /Invalid embedding response/);
  await assert.rejects(fetchBatch, /Invalid embedding response/);
});
