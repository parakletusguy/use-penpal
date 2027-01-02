import assert from "node:assert/strict";
import test from "node:test";
import { analysisColumns, analysisGuide, engineOnline, matchesRunEngine, supportsMethod } from "../lib/analysis-guide.ts";
import { packAnalysisJob, type AnalysisParameters } from "../lib/analysis-job.ts";
import { procedureLabels, type AnalysisRun } from "../lib/analysis-run.ts";
import type { DatasetColumnSetting, DatasetSummary, DatasetType } from "../lib/dataset.ts";

function setting(type: DatasetType, included = true): DatasetColumnSetting {
  return { type, name: type, included, missingTokens: [], trimText: false };
}

const settings = [setting("number", false), setting("number"), setting("text"), setting("date"), setting("boolean"), setting("number")];
const dataset: DatasetSummary = {
  id: "68d95b67-92bb-4ab3-933e-b28bb2b68142", file_name: "scores.csv", format: "csv", sheet_name: null,
  size_bytes: 80, sha256: "a".repeat(64), row_count: 0, column_count: 6, parser_version: 1, created_at: "2026-12-21T12:00:00Z",
};

test("the question picker exposes every method and the same column combinations as the job builder", () => {
  assert.deepEqual(Object.keys(analysisGuide).sort(), Object.keys(procedureLabels).sort());
  for (const procedure of Object.keys(analysisGuide) as AnalysisParameters["procedure"][]) {
    const { firstColumns, paired, missing } = analysisColumns(settings, procedure);
    assert.equal(missing, false);
    const visible: number[][] = [], allowed: number[][] = [];
    for (const { id } of firstColumns) {
      if (!paired) visible.push([id]);
      else for (const other of analysisColumns(settings, procedure, String(id)).secondColumns) visible.push([id, other.id]);
    }
    for (let a = 1; a <= settings.length; a++) {
      for (let b = 0; b <= settings.length; b++) {
        const input = { procedure, variables: b ? [a, b] : [a],
          ...(procedure === "anova" ? { engine: "jamovi" } : {}),
          ...(procedure === "welch" ? { groups: settings[b - 1]?.type === "boolean" ? [true, false] : ["a", "b"] } : {}),
          ...(procedure === "one-sample-t" ? { nullMean: 1 } : {}) } as AnalysisParameters;
        try {
          packAnalysisJob(dataset, 0, { rows: [], columns: [], notices: [] }, settings, input);
          allowed.push(input.variables);
        } catch { /* Unsupported combinations must stay out of the column controls. */ }
      }
    }
    assert.deepEqual(visible, allowed, procedure);
  }
});

test("missing variable guidance requires distinct included columns and respects numeric category codes", () => {
  const single = [setting("number"), setting("number", false), setting("text", false)];
  assert.equal(analysisColumns(single, "descriptive").missing, false);
  assert.equal(analysisColumns(single, "paired-t").missing, true);
  assert.equal(analysisColumns([setting("number"), setting("number")], "welch").missing, true);
  assert.equal(analysisColumns([setting("text"), setting("number")], "welch").missing, false);
  assert.equal(analysisColumns([setting("boolean"), setting("number")], "chi-square").missing, true);
  assert.equal(analysisColumns([setting("boolean"), setting("text")], "chi-square").missing, false);
  assert.equal(analysisColumns([setting("date")], "frequency").missing, false);
  assert.equal(analysisColumns([setting("number"), setting("number")], "anova").missing, true);
  assert.equal(analysisColumns([setting("text"), setting("number")], "anova").missing, false);
});

test("engine availability and method selection stay independent of prior run choices", () => {
  assert.equal(engineOnline({ available: true }, "python"), true);
  assert.equal(engineOnline({ available: true }, "jamovi"), false);
  const jamoviOnly = { available: false, jamoviAvailable: true };
  assert.equal(engineOnline(jamoviOnly, "python"), false);
  assert.equal(engineOnline(jamoviOnly, "jamovi"), true);
  const methods = Object.keys(analysisGuide) as AnalysisParameters["procedure"][];
  assert.deepEqual(methods.filter(method => supportsMethod("jamovi", method)).sort(),
    ["anova", "descriptive", "one-sample-t", "paired-t", "welch"]);
  assert.deepEqual(methods.filter(method => !supportsMethod("python", method)), ["anova"]);
});

test("a saved engine must match the original request and the manifest’s parameters and runtime", () => {
  const parameters: AnalysisParameters = { procedure: "descriptive", variables: [1] };
  const jamovi = { ...parameters, engine: "jamovi" as const };
  const run: AnalysisRun = {
    id: "1b795192-d3b4-4cfc-bfb8-1cddbf02b2c1", parameters, dataset_revision: 0, status: "completed", error_code: null,
    created_at: "2026-12-21T12:01:00Z", finished_at: "2026-12-21T12:01:02Z",
    result: {
      procedure: "descriptive", status: "completed", blockedReason: null, chart: null,
      counts: { totalRows: 3, usedRows: 3, missingRows: 0, invalidRows: 0, otherGroupRows: 0 },
      assumptions: [], warnings: [], tables: [], metrics: { mean: 2, median: 2 },
    },
    manifest: {
      schemaVersion: 1, runnerVersion: "1.0.1", parameters, packages: { python: "3", numpy: "2", scipy: "1" },
      dataset: { id: dataset.id, revision: 0, sha256: dataset.sha256, parserVersion: 1 },
      columns: [{ id: 1, name: "Score", type: "number" }], seed: null,
      inputSha256: "b".repeat(64), runnerSha256: "c".repeat(64), resultSha256: "d".repeat(64),
    },
  };
  assert.equal(matchesRunEngine(run, "python"), true);
  assert.equal(matchesRunEngine(run, "jamovi"), false);
  for (const status of ["running", "failed", "completed", "blocked"] as const) {
    assert.equal(matchesRunEngine({ ...run, status, manifest: null, parameters: jamovi }, "jamovi"),
      status === "running" || status === "failed", status);
  }
  assert.equal(matchesRunEngine({ ...run, parameters: jamovi }), false);
  assert.ok(run.manifest);
  const jamoviManifest = { ...run.manifest, runnerVersion: "jamovi-1.0.0", parameters: jamovi };
  assert.equal(matchesRunEngine({ ...run, parameters: jamovi, manifest: jamoviManifest }), false);
  const packages = { r: "4", jmv: "2", jmvcore: "2", digest: "1", jsonlite: "1" };
  const recorded = { ...run, parameters: jamovi, manifest: { ...jamoviManifest, packages } };
  assert.equal(matchesRunEngine(recorded, "jamovi"), true);
  assert.equal(matchesRunEngine({ ...recorded, dataset_revision: 3 }), false);
  assert.equal(matchesRunEngine({ ...recorded, result: null }), false);
  assert.equal(matchesRunEngine({ ...recorded, manifest: { ...recorded.manifest, runnerVersion: "1.0.1" } }), false);
});
