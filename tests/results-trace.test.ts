import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisRun } from "../lib/analysis-run.ts";
import { prepareResults, resultsBlocks } from "../lib/analysis-writing.ts";
import { compareResults, manuscriptRuns, resultsPage } from "../lib/results-trace.ts";
import { draftSchema, type Draft } from "../lib/workflow.ts";

const dataset = "b6f77b1b-a6a7-4a97-b439-47fd9e6ddd11";
const id = "64ee3266-bffe-4581-a0f5-fa83e55b5f97";
const other = "1543891b-aa8d-4531-be11-162bfcf247d7";

function savedRun(jamovi = false): AnalysisRun {
  const parameters = { procedure: "descriptive" as const, variables: [1] as [number],
    ...(jamovi ? { engine: "jamovi" as const } : {}) };
  return {
    id: jamovi ? other : id, status: "completed", parameters, dataset_revision: 2, error_code: null,
    created_at: "2026-12-21T12:00:00Z", finished_at: "2026-12-21T12:00:02Z",
    manifest: {
      schemaVersion: 1, runnerVersion: jamovi ? "jamovi-1.0.0" : "1.0.1",
      dataset: { id: dataset, revision: 2, parserVersion: 1, sha256: "a".repeat(64) },
      parameters, columns: [{ id: 1, name: "Score", type: "number" }], seed: null,
      packages: jamovi ? { r: "4.5", jmv: "2.6", jmvcore: "2.6", jsonlite: "2", digest: "1" }
        : { python: "3.12.16", scipy: "1.18.1", numpy: "2.5.5" },
      runnerSha256: "b".repeat(64), inputSha256: "c".repeat(64), resultSha256: "d".repeat(64),
    },
    result: {
      status: "completed", procedure: "descriptive", blockedReason: null, chart: null,
      counts: { totalRows: 5, usedRows: 4, missingRows: 1, invalidRows: 0, otherGroupRows: 0 },
      assumptions: [], warnings: [{ code: "incomplete-records", message: "One record was excluded." }],
      tables: [], metrics: { mean: 72.5, median: 73 },
    },
  };
}

function preview(jamovi = false) {
  const result = prepareResults(savedRun(jamovi), dataset);
  assert.ok(result);
  return result;
}

// Read through the saved draft schema so edits never mutate the expected worker output.
const draft = (content: Draft["content"]) => draftSchema.parse({ type: "doc", content });
const paragraph = (text: string) => ({ type: "paragraph" as const, content: [{ type: "text" as const, text }] });

test("each occurrence has its own paragraph and only the edited mean differs", () => {
  const saved = preview();
  const inserted = resultsBlocks(saved, true);
  const doc = draft([{ type: "sectionHeading", attrs: { id: "results", title: "Results", level: 1 } },
    ...inserted, ...inserted, { type: "sectionHeading", attrs: { id: "discussion", title: "Discussion", level: 1 } },
    ...resultsBlocks(saved, false)]);
  const table = doc.content[6];
  assert.equal(table.type, "manuscriptTable");
  table.attrs.rows[1][1] = "27.5";
  const places = manuscriptRuns(doc);
  assert.deepEqual(places.map(p => [p.section, p.paragraph]), [["results", 3], ["results", 6], ["discussion", 9]]);
  assert.deepEqual(compareResults(places[0], saved), { warnings: [], changes: [] });
  assert.deepEqual(compareResults(places[1], saved), {
    warnings: [], changes: [{ row: 2, column: 2, draft: "27.5", saved: "72.5" }],
  });
  assert.equal(places[2].table, undefined);
  assert.deepEqual(compareResults(places[2], saved), { warnings: [], changes: [] });
});

test("edited summary, label, header and caption, removed caution and missing cells are visible", () => {
  const saved = preview(true);
  const doc = draft(resultsBlocks(saved, true));
  const table = doc.content[1];
  assert.equal(table.type, "manuscriptTable");
  table.attrs.caption = table.attrs.caption.replace(" (jamovi)", "");
  table.attrs.firstRowHeader = false;
  table.attrs.rows[1][1] = "";
  table.attrs.rows.pop();
  doc.content[0] = paragraph(saved.summary.replace("72.5", "80"));
  doc.content.splice(2, 2, paragraph(saved.source.replace("revision 2", "revision 3")));
  const [place] = manuscriptRuns(doc);
  const comparison = compareResults(place, saved);
  assert.ok(comparison);
  for (const word of ["summary", "revision", "caption", "header", "cautions"]) {
    assert.ok(comparison.warnings.some(line => line.includes(word)), word);
  }
  assert.deepEqual(comparison.changes, [
    { row: 2, column: 2, draft: "", saved: "72.5" },
    { row: 3, column: 1, draft: undefined, saved: "Median" },
    { row: 3, column: 2, draft: undefined, saved: "73" },
  ]);
});

test("a table cannot supply the summary for an adjacent reference to a different run", () => {
  const a = preview(), b = preview(true);
  const blocks = resultsBlocks(a, true);
  const places = manuscriptRuns(draft([...blocks.slice(0, -1), paragraph(b.source), paragraph(id)]));
  assert.deepEqual(places.map(p => [p.reference.kind, p.reference.id]), [["caption", id], ["source", other]]);
  assert.equal(places[1].preceding, "");
  assert.equal(places[1].table, undefined);
  assert.equal(compareResults(places[0], b), null);
  assert.equal(compareResults(places[1], a), null);
  assert.ok(compareResults(places[0], a)?.warnings.some(line => line.includes("Only the table")));
  assert.ok(compareResults(places[1], b)?.warnings.some(line => line.includes("summary")));
});

test("missing provenance or a different dataset cannot produce a comparison baseline", () => {
  const run = savedRun();
  assert.equal(prepareResults(run, other), null);
  assert.equal(prepareResults({ ...run, manifest: null }, dataset), null);
  assert.equal(prepareResults({ ...run, result: null }, dataset), null);
  assert.equal(prepareResults({ ...run, dataset_revision: 3 }, dataset), null);
});

test("pagination keeps repeated references and fetches only the unique IDs for that page", () => {
  const a = preview(), b = preview(true);
  const places = manuscriptRuns(draft([a, a, a, a, a, a, b, a, b].flatMap(result => resultsBlocks(result, false))));
  const first = resultsPage(places);
  const second = resultsPage(places, "2");
  assert.deepEqual([first.pages, first.start, first.items.length, first.ids], [2, 0, 6, [id]]);
  assert.deepEqual([second.start, second.items.length, second.ids], [6, 3, [other, id]]);
  assert.deepEqual([...first.items, ...second.items], places);
  assert.deepEqual(resultsPage(places, "999"), second);
  for (const invalid of ["0", "-1", "1.5", "2e0"]) assert.deepEqual(resultsPage(places, invalid), first);
  assert.deepEqual(resultsPage([], "2"), { page: 1, pages: 1, start: 0, items: [], ids: [] });
});
