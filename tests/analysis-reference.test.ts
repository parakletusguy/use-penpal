import assert from "node:assert/strict";
import test from "node:test";
import { matchesAnalysisReference, parseAnalysisReference } from "../lib/analysis-reference.ts";
import type { AnalysisRun } from "../lib/analysis-run.ts";
import { prepareResults, resultsBlocks } from "../lib/analysis-writing.ts";

const dataset = "94d64c45-10d0-43ce-b3ac-089e443aeb00";
const id = "db7a9aa4-6bc7-4351-ae1d-04131726549a";
const parameters = { procedure: "descriptive" as const, variables: [1] as [number] };
const hash = "a".repeat(64);

function savedResult(revision: number) {
  const run: AnalysisRun = {
    id, status: "completed", parameters, dataset_revision: revision, error_code: null,
    created_at: "2026-12-01T00:00:00Z", finished_at: "2026-12-01T00:00:03Z",
    manifest: {
      schemaVersion: 1, runnerVersion: "1.0.1", dataset: { id: dataset, revision, parserVersion: 1, sha256: hash },
      parameters, columns: [{ id: 1, name: "Score", type: "number" }], seed: null,
      packages: { python: "3.12.16", scipy: "1.18.1", numpy: "2.5.5" },
      runnerSha256: hash, inputSha256: hash, resultSha256: hash,
    },
    result: {
      status: "completed", procedure: "descriptive", blockedReason: null, chart: null,
      counts: { totalRows: 3, usedRows: 3, missingRows: 0, invalidRows: 0, otherGroupRows: 0 },
      assumptions: [], warnings: [], tables: [], metrics: { mean: 2, median: 2 },
    },
  };
  const preview = prepareResults(run, dataset);
  assert.ok(preview);
  return preview;
}

test("a saved run can be located by its ID, the inserted reference or the editable table caption", () => {
  for (const version of [0, 17]) {
    const preview = savedResult(version);
    const inserted = resultsBlocks(preview, true);
    const line = inserted.at(-1);
    assert.ok(line?.type === "paragraph" && line.content?.[0]?.type === "text");
    const table = inserted[1];
    assert.equal(table.type, "manuscriptTable");
    const values = { source: line.content[0].text, caption: table.attrs.caption, id: id.toUpperCase() };
    for (const [kind, text] of Object.entries(values)) {
      const reference = parseAnalysisReference(text.replaceAll(" · ", "\n·\t"));
      assert.ok(reference);
      assert.equal(reference.id, id);
      assert.equal(reference.kind, kind);
      assert.equal(matchesAnalysisReference(reference, preview), true);
      assert.equal(matchesAnalysisReference(reference, { ...preview, id: dataset }), false);
    }
  }
});

test("editing a method, caption or revision preserves the lookup ID and invalidates the original reference", () => {
  const original = savedResult(17);
  assert.ok(original.table);
  for (const text of [
    original.source.replace("revision 17", "revision 18"),
    original.source.replace("Descriptive statistics", "Pearson correlation"),
    original.table.caption.replace("Descriptive statistics", "Welch t-test"),
    "Analysis run " + id,
  ]) {
    const reference = parseAnalysisReference(text);
    assert.ok(reference);
    assert.equal(reference.id, id);
    assert.equal(matchesAnalysisReference(reference, original), false);
  }
});

test("analysis lookup rejects partial identifiers, URLs, query strings and unrelated prose", () => {
  for (const value of ["", id.slice(0, 30), id + "&download=package", "https://example.org/" + id,
    "Analysis run " + id + "?download=manifest", "Text about " + id, id + "\n" + dataset, "Run " + id]) {
    assert.equal(parseAnalysisReference(value), null);
  }
});
