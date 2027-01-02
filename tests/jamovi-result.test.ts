import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { encodeAnalysisJob, packAnalysisJob, type AnalysisJob, type AnalysisParameters } from "../lib/analysis-job.ts";
import { analysisRunInput, analysisWorkerResponse, type AnalysisWorkerResponse } from "../lib/analysis-run.ts";
import { originalDatasetSettings, type DatasetCell, type DatasetContent, type DatasetSummary } from "../lib/dataset.ts";
import { matchesJamoviJob, validJamoviOutput } from "../lib/jamovi-result.ts";
import { welchJob } from "../workers/analysis-probes.mjs";

// Test the application boundary with synthetic worker responses. No external execution.
const classes = welchJob.rows.map(([score, group]) => [String(group), String(score)]);
const welch = { engine: "jamovi", procedure: "welch", groups: ["15", "25"], variables: [2, 1] } satisfies AnalysisParameters;
const anova = { engine: "jamovi", procedure: "anova", variables: [2, 1] } satisfies AnalysisParameters;
const small = { code: "small-sample", message: "At least one group has fewer than ten observations. Inspect outliers and group distributions." };
const python = { python: "3.12.16", numpy: "2.5.5", scipy: "1.18.1" };
const tMetrics = { t: 6 / Math.sqrt(10), degreesOfFreedom: 5.4, pValue: 0.11195500342596126,
  meanDifference: 6, ciLower: -1.9510792067883118, ciUpper: 13.951079206788311 };
const fMetrics = { fStatistic: 3.6, numeratorDF: 1, denominatorDF: 5.4, pValue: tMetrics.pValue };

function pack(parameters: AnalysisParameters, rows: DatasetCell[][] = classes) {
  const content: DatasetContent = {
    columns: [parameters.procedure === "paired-t" ? { name: "baseline", original: "baseline", type: "number" }
      : { name: "class_size", original: "class_size", type: "text" },
      { name: "assessment_score", original: "assessment_score", type: "number" }],
    rows: rows.map((cells, i) => ({ cells, number: i + 2 })), notices: [],
  };
  const dataset: DatasetSummary = { id: welchJob.dataset.id, file_name: "scores.csv", format: "csv", sheet_name: null,
    size_bytes: 120, sha256: welchJob.dataset.sha256, row_count: rows.length, column_count: 2, parser_version: 1,
    created_at: "2026-12-22T00:00:00Z" };
  return packAnalysisJob(dataset, 1, content, originalDatasetSettings(content), parameters);
}

function response(job: AnalysisJob, metrics: AnalysisWorkerResponse["result"]["metrics"]): AnalysisWorkerResponse {
  const method = job.parameters.procedure;
  const infer = method !== "descriptive" && method !== "anova";
  const grouped = method === "welch" || method === "anova";
  return {
    manifest: {
      schemaVersion: 1, runnerVersion: "jamovi-1.0.0", columns: structuredClone(job.columns), dataset: { ...job.dataset },
      parameters: { ...structuredClone(job.parameters), ...(infer ? { alternative: "two-sided", confidenceLevel: .95 } : {}) },
      seed: null, packages: { r: "4.5.1", jmv: "2.6.1", jmvcore: "2.6.0", jsonlite: "2.0.0", digest: "0.6.39" },
      inputSha256: createHash("sha256").update(encodeAnalysisJob(job)).digest("hex"),
      runnerSha256: "b".repeat(64), resultSha256: "c".repeat(64),
    },
    result: {
      procedure: method, status: "completed", blockedReason: null, chart: null, metrics: { ...metrics },
      counts: { totalRows: job.rows.length, usedRows: job.rows.length, missingRows: 0, invalidRows: 0, otherGroupRows: 0 },
      tables: grouped ? [{ id: "groups", title: "Group summaries", columns: ["Group", "N", "Mean"],
        rows: [["15", 4, 78], ["25", 4, 72]] }] : [],
      assumptions: ["Each included row must represent an independent observation."],
      warnings: method === "descriptive" ? [] : [{ ...small }],
    },
  };
}

function accepted(value: unknown) {
  const parsed = analysisWorkerResponse.safeParse(value);
  return parsed.success && validJamoviOutput(parsed.data);
}

test("engine choice is explicit and legacy Python requests retain their original parameters", () => {
  const legacy = { id: welchJob.dataset.id, revision: 1, parameters: welchJob.parameters };
  assert.deepEqual(analysisRunInput.parse(legacy), legacy);
  const encoded = JSON.parse(new TextDecoder().decode(encodeAnalysisJob(pack(analysisRunInput.parse(legacy).parameters))));
  assert.equal(Object.hasOwn(encoded.parameters, "engine"), false);
  assert.deepEqual(encoded.rows, welchJob.rows);
  for (const parameters of [welch, anova]) {
    assert.deepEqual(analysisRunInput.parse({ ...legacy, parameters }).parameters, parameters);
  }
  for (const parameters of [
    { ...welch, engine: "python" }, { ...anova, engine: undefined }, { ...anova, variables: [2, 2] },
    { ...anova, procedure: "pearson" }, { ...anova, procedure: "linear-regression" }, { ...anova, procedure: "chi-square" },
    { engine: "jamovi", procedure: "frequency", variables: [2] }, { ...welch, groups: ["15", "15"] },
  ]) assert.equal(analysisRunInput.safeParse({ ...legacy, parameters }).success, false);
  assert.throws(() => pack({ ...anova, variables: [1, 2] }), /column types/);
  assert.throws(() => pack({ ...welch, groups: [true, false] }), /column types/);
});

test("jamovi requires its own manifest, runtime packages and matching supported method", () => {
  const output = response(pack(welch), tMetrics);
  assert.ok(accepted(output));
  const { manifest, result } = output;
  const legacy = { ...manifest, runnerVersion: "1.0.1", packages: python,
    parameters: { ...welchJob.parameters, alternative: "two-sided", confidenceLevel: .95 } };
  assert.ok(analysisWorkerResponse.safeParse({ result, manifest: legacy }).success);
  for (const change of [legacy, { packages: python }, { runnerVersion: "1.0.1" }, { parameters: legacy.parameters },
    { parameters: { ...manifest.parameters, procedure: "anova" } }, { inputSha256: "missing" },
    { packages: { ...manifest.packages, ...python } }, { packages: { ...manifest.packages, jmv: "unknown" } }]) {
    assert.equal(accepted({ result, manifest: { ...manifest, ...change } }), false);
  }
  assert.equal(accepted({ result: { ...result, procedure: "pearson" },
    manifest: { ...manifest, parameters: { ...manifest.parameters, procedure: "pearson" } } }), false);
});

test("t and ANOVA results reject invalid probabilities, intervals, denominators and row counts", () => {
  for (const params of [welch, anova]) {
    const f = params.procedure === "anova";
    const output = response(pack(params), f ? fMetrics : tMetrics);
    const { manifest, result } = output;
    assert.ok(accepted(output));
    const invalid = f ? [{ numeratorDF: 0 }, { denominatorDF: 0 }, { denominatorDF: null }, { fStatistic: -1 }]
      : [{ degreesOfFreedom: 0 }, { t: null }, { ciLower: 9 }, { ciUpper: 1 }];
    for (const change of [...invalid, ...[-.1, 1.01, NaN, Infinity, null, undefined, "0.1"].map(pValue => ({ pValue }))]) {
      assert.equal(accepted({ manifest, result: { ...result, metrics: { ...result.metrics, ...change } } }), false);
    }
    for (const change of [{ assumptions: [] }, { counts: { ...result.counts, totalRows: 7 } },
      { warnings: [{ code: "small-sample", message: "" }] }, { warnings: [{ message: "Missing code" }] }]) {
      assert.equal(accepted({ manifest, result: { ...result, ...change } }), false);
    }
  }
});

test("a single observation permits a missing sample deviation, and blocked results carry no statistics", () => {
  const job = pack({ engine: "jamovi", procedure: "descriptive", variables: [2] }, [["15", "72"]]);
  const value = response(job, { mean: 72, median: 72, min: 72, max: 72, sd: null });
  assert.ok(accepted(value));
  value.result.metrics.sd = 0;
  assert.equal(accepted(value), false);
  const blocked = response(pack(anova, [["15", "72"], ["15", "80"]]), {});
  blocked.result.status = "blocked";
  blocked.result.warnings = [];
  blocked.result.blockedReason = { code: "group-count", message: "Use 2 to 20 observed groups." };
  assert.equal(accepted(blocked), false);
  blocked.result.tables = [];
  assert.ok(accepted(blocked));
  blocked.result.metrics.pValue = 0;
  assert.equal(accepted(blocked), false);
});

type Edit = (value: AnalysisWorkerResponse) => void;

function checkJob(job: AnalysisJob, output: AnalysisWorkerResponse, edits: Record<string, Edit>) {
  assert.ok(matchesJamoviJob(job, analysisWorkerResponse.parse(output)), job.parameters.procedure);
  for (const [reason, edit] of Object.entries(edits)) {
    const changed = structuredClone(output);
    edit(changed);
    assert.equal(matchesJamoviJob(job, analysisWorkerResponse.parse(changed)), false, reason);
  }
}

test("the Welch job fixes column and group order, exclusions, warnings and the signed difference", () => {
  const job = pack(welch, [...classes, ["30", "45"], ["15", null], ["25", "invalid"]]);
  const output = response(job, tMetrics);
  output.result.counts = { totalRows: 11, usedRows: 8, missingRows: 1, invalidRows: 1, otherGroupRows: 1 };
  output.result.warnings.unshift(
    { code: "incomplete-records", message: "Records with missing or invalid selected values were excluded. Check the effect of those exclusions." },
    { code: "other-groups", message: "Complete records outside the two chosen groups were excluded." });
  checkJob(job, output, {
    "wrong column": v => { v.manifest.columns[0].name = "Other"; },
    "different confidence": v => { v.manifest.parameters.confidenceLevel = .9; },
    "reversed settings": v => { v.manifest.parameters.groups = ["25", "15"]; },
    "reversed rows": v => { v.result.tables[0].rows.reverse(); },
    "wrong group count": v => { v.result.tables[0].rows[0][1] = 3; },
    "wrong group mean": v => { v.result.tables[0].rows[1][2] = 73; },
    "extra method output": v => { v.result.metrics.fStatistic = 3.6; },
    "impossible df": v => { v.result.metrics.degreesOfFreedom = 1000; },
    "reversed contrast": v => {
      Object.assign(v.result.metrics, { t: -tMetrics.t, meanDifference: -6, ciLower: -tMetrics.ciUpper, ciUpper: -tMetrics.ciLower });
    },
    "incorrect exclusion counts": v => { v.result.counts.usedRows++; v.result.counts.invalidRows--; },
    "missing exclusion warning": v => { v.result.warnings.splice(0, 1); },
    "missing other group warning": v => { v.result.warnings.splice(1, 1); },
    "missing small sample warning": v => { v.result.warnings.pop(); },
  });
});

test("Welch ANOVA must describe the observed groups and their degrees of freedom", () => {
  const job = pack(anova);
  checkJob(job, response(job, fMetrics), {
    "missing group table": v => { v.result.tables = []; },
    "different group": v => { v.result.tables[0].rows[1][0] = "30"; },
    "too many numerator df": v => { v.result.metrics.numeratorDF = 2; },
    "impossible denominator": v => { v.result.metrics.denominatorDF = 1000; },
    "unexpected exclusion warning": v => { v.result.warnings.push({ code: "other-groups", message: "False exclusion" }); },
  });
});

test("a nonzero comparison mean is part of the one-sample effect and its interval", () => {
  const job = pack({ engine: "jamovi", procedure: "one-sample-t", variables: [2], nullMean: 1 },
    [["15", "1"], ["15", "2"], ["25", "3"]]);
  const radius = 4.302652729696142 / Math.sqrt(3);
  const output = response(job, { t: Math.sqrt(3), degreesOfFreedom: 2, meanDifference: 1,
    ciLower: 1 - radius, ciUpper: 1 + radius, pValue: 1 - Math.sqrt(3 / 5) });
  output.result.warnings[0].message = "Fewer than ten observations were included. Inspect the distribution before interpreting the test.";
  checkJob(job, output, {
    "different null mean": v => { v.manifest.parameters.nullMean = 0; },
    "wrong effect": v => {
      Object.assign(v.result.metrics, { t: 2 * Math.sqrt(3), meanDifference: 2, ciLower: 2 - radius, ciUpper: 2 + radius });
    },
    "wrong df": v => { v.result.metrics.degreesOfFreedom = 1; },
    "wrong sign": v => { v.result.metrics.t = -Math.sqrt(3); },
  });
});

test("paired t-test results follow the column order within each source row", () => {
  const job = pack({ engine: "jamovi", procedure: "paired-t", variables: [2, 1] },
    [["4", "5"], ["5", "7"], ["7", "10"]]);
  const radius = 4.302652729696142 / Math.sqrt(3);
  const output = response(job, { t: 2 * Math.sqrt(3), degreesOfFreedom: 2, meanDifference: 2,
    ciLower: 2 - radius, ciUpper: 2 + radius, pValue: 1 - Math.sqrt(6 / 7) });
  output.result.warnings[0].message = "Fewer than ten observations were included. Inspect the distribution before interpreting the test.";
  output.result.assumptions = ["Each row must contain a matched pair. Pairs must be independent of one another."];
  checkJob(job, output, {
    "reversed columns": v => { v.manifest.columns.reverse(); },
    "reversed differences": v => {
      Object.assign(v.result.metrics, { t: -2 * Math.sqrt(3), meanDifference: -2, ciLower: -2 - radius, ciUpper: -2 + radius });
    },
  });
});
