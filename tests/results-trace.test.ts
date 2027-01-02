import assert from "node:assert/strict";
import test from "node:test";
import type { AnalysisRun } from "../lib/analysis-run.ts";
import { prepareResults, resultsBlocks } from "../lib/analysis-writing.ts";
import { compareResults, manuscriptRuns, resultsPage } from "../lib/results-trace.ts";
import { assessExportReadiness } from "../lib/export-readiness.ts";
import { reviewManuscript } from "../lib/manuscript-review.ts";
import { startingProfile } from "../lib/research-profile.ts";
import { reviewResultPath, reviewResultTarget } from "../lib/review-model.ts";
import { reviewReportedResults } from "../lib/review-results.ts";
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

test("a review jump never opens the same ordinal in a newer manuscript", () => {
  const a = preview(), b = preview(true);
  const results = (list: typeof a[]) => manuscriptRuns(draft(list.flatMap(result => resultsBlocks(result, false))));
  const initial = results([a]);
  const revised = results([b, a]);
  const link = new URL(reviewResultPath(id, 0, 1, 1), "https://example.test");
  const request = Object.fromEntries(link.searchParams);
  assert.equal(link.hash, "#reported-result-1");
  assert.equal(initial[0].reference.id, id);
  assert.equal(revised[0].reference.id, other);
  assert.deepEqual(reviewResultTarget(request, 0, resultsPage(initial)), { stale: false, ordinal: 1 });
  assert.deepEqual(reviewResultTarget(request, 1, resultsPage(revised)), { stale: true });
  assert.deepEqual(reviewResultTarget({}, 1, resultsPage(revised)), { stale: false });
});

test("linked results must belong to the requested page and use the exact saved version", () => {
  const current = { page: 2, start: 6, items: [{}, {}] };
  const valid = { reviewVersion: "5", resultPage: "2", result: "8" };
  assert.deepEqual(reviewResultTarget(valid, 5, current), { stale: false, ordinal: 8 });
  for (const result of ["6", "9", "8.0", "08", ""]) {
    assert.deepEqual(reviewResultTarget({ ...valid, result }, 5, current), { stale: true });
  }
  assert.deepEqual(reviewResultTarget({ ...valid, resultPage: "3" }, 5, current), { stale: true });
  assert.deepEqual(reviewResultTarget({ ...valid, reviewVersion: undefined }, 5, current), { stale: true });
  const page = Object.fromEntries(new URL(reviewResultPath(id, 5, 2), "https://example.test").searchParams);
  assert.deepEqual(reviewResultTarget(page, 5, current), { stale: false });
  assert.deepEqual(reviewResultTarget(page, 6, current), { stale: true });
});

const loadRun = async () => [{ ...savedRun(), dataset_id: dataset }];
const heading = (id: string, title: string) => ({ type: "sectionHeading" as const, attrs: { id, title, level: 1 as const } });

async function readiness(doc: Draft, load: Parameters<typeof reviewReportedResults>[1] = loadRun) {
  const results = await reviewReportedResults(doc, load);
  const review = reviewManuscript(doc, startingProfile("Survey scores"), "completed", [], [], [], results.findings);
  const version = 4;
  const report = { ...review, version, profileVersion: 1, limited: results.limited || review.limited };
  const decisions = report.findings.map(({ key }) => ({ finding_key: key, state: "acknowledged" as const,
    note: "Reviewed against the saved analysis", version: 1, updated_at: "2026-12-22T17:00:00Z" }));
  return { report, open: assessExportReadiness(version, { ...report, decisions: [] }, [], true),
    acknowledged: assessExportReadiness(version, { ...report, decisions }, [], true) };
}

const manuscript = () => draft([heading("introduction", "Introduction"), paragraph("We studied pupil scores."),
  heading("methods", "Methods"), paragraph("We calculated descriptive statistics."),
  heading("results", "Results"), ...resultsBlocks(preview(), true),
  heading("limits", "Limitations"), paragraph("Only one school participated.")]);

test("verified export requires correcting a linked cell even after acknowledgement, while wording can be reviewed", async () => {
  const doc = manuscript();
  const original = await readiness(doc);
  assert.equal(original.open.eligible, true, JSON.stringify(original.report.findings));
  const table = doc.content[6];
  assert.equal(table.type, "manuscriptTable");
  table.attrs.rows[1][1] = "275000";
  const mismatch = await readiness(doc);
  assert.equal(mismatch.acknowledged.eligible, false);
  assert.match(mismatch.open.findings[0].fix, /row 2, column 2/);
  assert.match(mismatch.open.findings[0].location, /Results · Paragraph 5 · Result 1/);
  assert.doesNotMatch(JSON.stringify(mismatch.report.findings), /275000|72\.5/);
  assert.deepEqual((await readiness(doc)).report.findings, mismatch.report.findings);
  table.attrs.rows[1][1] = "72.5";
  assert.equal((await readiness(doc)).open.eligible, true);
  doc.content[5] = paragraph("The average result was 72.5.");
  const reworded = await readiness(doc);
  assert.equal(reworded.open.eligible, false);
  assert.equal(reworded.acknowledged.eligible, true);
  assert.match(reworded.report.findings[0].rationale, /summary/);
});

test("a foreign, missing or inconsistent run blocks readiness, and a failed lookup leaves coverage incomplete", async () => {
  for (const runs of [[], [{ ...savedRun(), dataset_id: other }], [{ ...savedRun(), dataset_id: dataset, manifest: null }]]) {
    const check = await readiness(manuscript(), async () => runs);
    assert.equal(check.acknowledged.eligible, false);
    assert.equal(check.report.findings[0].title, "Reported result cannot be verified");
  }
  const unavailable = await readiness(manuscript(), async () => { throw new Error("offline"); });
  assert.equal(unavailable.acknowledged.eligible, false);
  assert.equal(unavailable.report.limited, true);
  assert.equal(unavailable.report.findings.length, 0);
  await reviewReportedResults(draft([paragraph("Nothing linked here.")]), async () => { assert.fail("unexpected run lookup"); });
});

test("broken generated references are flagged without looking up arbitrary prose", async () => {
  const doc = draft([paragraph("Analysis run in March showed consistent findings."),
    paragraph(preview().source.replace(id, id.slice(0, -2))),
    { type: "manuscriptTable", attrs: { caption: "Descriptive statistics · Run " + other.slice(0, -1), firstRowHeader: true, rows: [["Score"]] } }]);
  const result = await reviewReportedResults(doc, async () => { assert.fail("unexpected run lookup"); });
  assert.deepEqual(result.findings.map(f => [f.severity, f.location?.paragraph]), [["critical", 2], ["critical", null]]);
});

test("review deduplicates lookups across pages, distinguishes occurrences, and never silently skips excess runs", async () => {
  const doc = draft(Array.from({ length: 7 }, () => resultsBlocks(preview(), true)).flat());
  const last = doc.content[25];
  assert.equal(last.type, "manuscriptTable");
  last.attrs.rows[1][1] = "99";
  const calls: string[][] = [];
  const result = await reviewReportedResults(doc, async ids => { calls.push(ids); return loadRun(); });
  assert.deepEqual(calls, [[id]]);
  assert.equal(result.findings.length, 1);
  assert.deepEqual(result.findings[0].reportedResult, { ordinal: 7, page: 2 });
  const many = draft(Array.from({ length: 25 }, (_, i) =>
    paragraph("Analysis run " + id.slice(0, -2) + String(i).padStart(2, "0"))));
  const batches: string[][] = [];
  const capped = await reviewReportedResults(many, async ids => { batches.push(ids); return []; });
  assert.equal(capped.limited, true);
  assert.deepEqual(batches.map(ids => ids.length), [6, 6, 6, 6]);
});
