import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { strToU8, unzipSync } from "fflate";
import { AnalysisArchiveConflict, analysisRunnerFile, buildAnalysisArchive, cleanedDatasetCsv, streamExport } from "../lib/analysis-export.ts";
import { explainAnalysis } from "../lib/analysis-explanation.ts";
import { encodeAnalysisJob, packAnalysisJob } from "../lib/analysis-job.ts";
import type { AnalysisRun } from "../lib/analysis-run.ts";
import { readDatasetFile } from "../lib/dataset-import.ts";
import { originalDatasetSettings, type DatasetSummary } from "../lib/dataset.ts";

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const original = strToU8('Amount,Code,Other\n2,001,=4+4\n3,002," spaced "\n4,003,x\n5,004,y\nNA,005,z\n');
const parsed = readDatasetFile(original, "csv");
assert.ok("content" in parsed);
const { content } = parsed;
const dataset: DatasetSummary = { id: "9aad7510-9764-477f-823a-000000000004", file_name: "data.csv", format: "csv",
  sheet_name: null, size_bytes: original.length, sha256: digest(original), row_count: 5, column_count: 3, parser_version: 1,
  created_at: "2026-12-05T00:00:00Z" };
const settings = originalDatasetSettings(content);
settings[0].missingTokens = ["NA"];
settings[1].included = false;
settings[2].trimText = true;

test("cleaned CSV exports retained columns, blank unavailable values and safe spreadsheet text", async () => {
  const bytes = cleanedDatasetCsv(content, settings);
  assert.equal(text(bytes), '"Amount","Other"\r\n2,"\'=4+4"\r\n3,"spaced"\r\n4,"x"\r\n5,"y"\r\n,"z"\r\n');
  const streamed = await new Response(streamExport(bytes)).arrayBuffer();
  assert.deepEqual(new Uint8Array(streamed), bytes);
  assert.ok(text(original).includes("Code"));
});

test("analysis archives bind the exact script, input and dependencies to the saved revision", async () => {
  const script = (version: string) => readFile(new URL("../workers/analysis/" + analysisRunnerFile(version), import.meta.url));
  const runner = await script("1.0.1");
  assert.ok(text(runner).includes('RUNNER_VERSION = "1.0.1"'));
  assert.throws(() => analysisRunnerFile("unknown"), AnalysisArchiveConflict);
  const requirements = await readFile(new URL("../workers/analysis/requirements.txt", import.meta.url));
  const parameters = { variables: [1] as [number], procedure: "descriptive" as const };
  const job = packAnalysisJob(dataset, 2, content, settings, parameters);
  const run: AnalysisRun = {
    id: "7ac1c30d-7928-4ef0-9c1f-905bda5b0b19", status: "completed", dataset_revision: 2, parameters,
    created_at: "2026-12-05T00:00:00Z", finished_at: "2026-12-05T00:00:02Z", error_code: null,
    manifest: { schemaVersion: 1, runnerVersion: "1.0.1", dataset: job.dataset, parameters, columns: job.columns,
      packages: { python: "3.12.16", scipy: "1.18.1", numpy: "2.5.5" }, seed: null,
      inputSha256: digest(encodeAnalysisJob(job)), runnerSha256: digest(runner), resultSha256: "a".repeat(64) },
    result: { procedure: "descriptive", status: "completed", counts: { totalRows: 5, usedRows: 4, missingRows: 1, invalidRows: 0, otherGroupRows: 0 },
      assumptions: ["The analysis uses complete cases."], warnings: [{ code: "incomplete-records", message: "One record was excluded." }],
      metrics: { mean: 3.5, median: 3.5 }, tables: [{ id: "values", title: "Values", columns: ["Label", "Count"], rows: [["Available", 4]] }],
      chart: null, blockedReason: null },
  };
  const source = { dataset, content, settings };
  const archive = unzipSync(buildAnalysisArchive(run, source, { runner, requirements }));
  const manifest = JSON.parse(text(archive["manifest.json"]));
  assert.equal(manifest.runId, run.id);
  assert.equal(manifest.dataset.revision, 2);
  assert.equal(manifest.inputSha256, digest(archive["job.json"]));
  assert.equal(manifest.runnerSha256, digest(archive["runner.py"]));
  assert.deepEqual(JSON.parse(text(archive["results.json"])), run.result);
  for (const [name, hash] of Object.entries(manifest.files)) assert.equal(digest(archive[name]), hash);
  assert.equal(text(archive["table-1.csv"]), '"Label","Count"\r\n"Available",4\r\n');
  assert.match(text(archive["report.md"]), /had a mean of 3\.5 and a median of 3\.5/);
  assert.match(text(archive["report.md"]), /One record was excluded/);
  const lfRunner = strToU8(text(runner).replaceAll("\r\n", "\n"));
  const crlfRunner = strToU8(text(lfRunner).replaceAll("\n", "\r\n"));
  assert.notEqual(digest(lfRunner), digest(crlfRunner));
  assert.ok(run.manifest);
  const legacy = await script("1.0.0");
  assert.equal(digest(legacy), "0e42bbd404d24b410d265e7e4d8dcbd61242c869beb6abb443b9bade539e60e6");
  for (const recorded of [legacy, strToU8(text(legacy).replaceAll("\n", "\r\n"))]) {
    const historical = { ...run, manifest: { ...run.manifest, runnerVersion: "1.0.0", runnerSha256: digest(recorded) } };
    const files = unzipSync(buildAnalysisArchive(historical, source, { runner: legacy, requirements }));
    assert.equal(digest(files["runner.py"]), digest(recorded));
    assert.throws(() => buildAnalysisArchive(historical, source, { runner, requirements }), AnalysisArchiveConflict);
  }
  for (const [local, recorded] of [[lfRunner, crlfRunner], [crlfRunner, lfRunner]]) {
    const previousRun = { ...run, manifest: { ...run.manifest, runnerSha256: digest(recorded) } };
    const reproduced = unzipSync(buildAnalysisArchive(previousRun, source, { runner: local, requirements }));
    assert.deepEqual(reproduced["runner.py"], recorded);
  }
  assert.throws(() => buildAnalysisArchive(run, source, { runner: strToU8("different"), requirements }), AnalysisArchiveConflict);
  assert.throws(() => buildAnalysisArchive(run, source, { runner, requirements: strToU8("numpy==2.5.4\nscipy==1.18.1") }), AnalysisArchiveConflict);
  assert.throws(() => buildAnalysisArchive({ ...run, dataset_revision: 3 }, source, { runner, requirements }), AnalysisArchiveConflict);
  // The worker adds inference details alongside the submitted settings.
  const inferential = { procedure: "one-sample-t" as const, variables: [1] as [number], nullMean: 3 };
  const inferentialJob = packAnalysisJob(dataset, 2, content, settings, inferential);
  assert.ok(run.result);
  const inference = { ...run, parameters: inferential, result: { ...run.result, procedure: inferential.procedure },
    manifest: { ...run.manifest, parameters: { ...inferential, alternative: "two-sided", confidenceLevel: .95 },
      inputSha256: digest(encodeAnalysisJob(inferentialJob)) } };
  const inferred = unzipSync(buildAnalysisArchive(inference, source, { runner, requirements }));
  assert.equal(JSON.parse(text(inferred["manifest.json"])).parameters.confidenceLevel, .95);
});

test("selected package omits unrelated identifiers, keeps input order, exclusions and exact replay bytes", () => {
  const sample = readDatasetFile(strToU8("Group,Participant,Score\nA,alice-example,3\nB,bruno-example,4\nC,vera-example,NA\n"), "csv");
  assert.ok("content" in sample);
  const settings = originalDatasetSettings(sample.content);
  settings[2].type = "number";
  settings[2].missingTokens = ["NA"];
  const parameters = { procedure: "welch" as const, variables: [3, 1] as [number, number], groups: ["A", "B"] as [string, string] };
  const source = { dataset: { ...dataset, row_count: 3 }, content: sample.content, settings };
  const job = packAnalysisJob(source.dataset, 1, sample.content, settings, parameters);
  const runner = strToU8("fixture");
  const assets = { runner, requirements: strToU8("numpy==2.5.4\nscipy==1.18.1") };
  const manifest = { schemaVersion: 1 as const, runnerVersion: "1.0.1", dataset: job.dataset, columns: job.columns, seed: null,
    parameters: { ...parameters, confidenceLevel: .95, alternative: "two-sided" },
    packages: { python: "3.12.16", numpy: "2.5.4", scipy: "1.18.1" },
    inputSha256: digest(encodeAnalysisJob(job)), runnerSha256: digest(runner), resultSha256: "e".repeat(64) };
  const run: AnalysisRun = {
    id: "7ac1c30d-7928-4ef0-9c1f-905bda5b0b19", status: "blocked", dataset_revision: 1, parameters, manifest,
    created_at: "2026-12-05T00:00:00Z", finished_at: "2026-12-05T00:00:02Z", error_code: null,
    result: { procedure: "welch", status: "blocked", counts: { totalRows: 3, usedRows: 2, missingRows: 1, invalidRows: 0, otherGroupRows: 0 },
      assumptions: [], warnings: [], metrics: {}, tables: [], chart: null, blockedReason: { code: "small-group", message: "Too few records." } },
  };
  const full = unzipSync(buildAnalysisArchive(run, source, assets));
  assert.match(text(full["cleaned-data.csv"]), /alice-example/);
  const files = unzipSync(buildAnalysisArchive(run, source, assets, "selected"));
  assert.equal(text(files["cleaned-data.csv"]), '"Score","Group"\r\n3,"A"\r\n4,"B"\r\n,"C"\r\n');
  assert.match(text(files["column-dictionary.csv"]), /3,"Score","number",1,0\r\n1,"Group","text",0,0/);
  assert.match(text(files["README.txt"]), /All input rows/);
  for (const bytes of Object.values(files)) assert.doesNotMatch(text(bytes), /Participant|alice-example|bruno-example|vera-example/);
  for (const name of ["job.json", "runner.py", "results.json", "report.md"]) assert.deepEqual(files[name], full[name]);
  const stored = JSON.parse(text(files["manifest.json"]));
  assert.equal(stored.inputSha256, digest(files["job.json"]));
  for (const [name, hash] of Object.entries(stored.files)) assert.equal(digest(files[name]), hash);
  const mislabeled = { ...manifest, columns: [{ ...job.columns[0], name: "Participant" }, job.columns[1]] };
  assert.throws(() => buildAnalysisArchive({ ...run, manifest: mislabeled }, source, assets, "selected"), AnalysisArchiveConflict);
});

test("jamovi packages carry the recorded R script, job and R versions without Python assets", async () => {
  const runnerVersion = "jamovi-1.0.0";
  assert.equal(analysisRunnerFile(runnerVersion), "runner.R");
  // This unit case tests byte preservation using an inert fixture. Emmanuel verifies the runnable script separately.
  const runner = strToU8("# Synthetic archive fixture\n# Reproduce the exact line endings.\n");
  assert.throws(() => analysisRunnerFile("jamovi-unknown"), AnalysisArchiveConflict);
  const parameters = { engine: "jamovi" as const, procedure: "descriptive" as const, variables: [1] as [number] };
  const job = packAnalysisJob(dataset, 2, content, settings, parameters);
  const packages = { r: "4.4.2", jmv: "2.6.1", jmvcore: "2.6.1", jsonlite: "1.8.9", digest: "0.6.37" };
  const manifest = { schemaVersion: 1 as const, runnerVersion, dataset: job.dataset, parameters, columns: job.columns,
    packages, seed: null, inputSha256: digest(encodeAnalysisJob(job)), runnerSha256: digest(runner), resultSha256: "b".repeat(64) };
  const run: AnalysisRun = {
    id: "7ac1c30d-7928-4ef0-9c1f-905bda5b0b19", status: "completed", dataset_revision: 2, parameters, manifest,
    created_at: "2026-12-05T00:00:00Z", finished_at: "2026-12-05T00:00:02Z", error_code: null,
    result: { procedure: "descriptive", status: "completed", counts: { totalRows: 5, usedRows: 4, missingRows: 1, invalidRows: 0, otherGroupRows: 0 },
      assumptions: [], warnings: [], metrics: { mean: 3.5, median: 3.5 }, tables: [], chart: null, blockedReason: null },
  };
  const source = { dataset, content, settings };
  const assets = { runner, requirements: new Uint8Array() };
  const archive = unzipSync(buildAnalysisArchive(run, source, assets));
  const stored = JSON.parse(text(archive["manifest.json"]));
  assert.deepEqual(JSON.parse(text(archive["R-versions.json"])), packages);
  assert.deepEqual(stored.packages, packages);
  assert.equal(stored.runnerSha256, digest(archive["runner.R"]));
  assert.equal(stored.inputSha256, digest(archive["job.json"]));
  assert.deepEqual(JSON.parse(text(archive["job.json"])), job);
  for (const [name, hash] of Object.entries(stored.files)) assert.equal(digest(archive[name]), hash);
  assert.equal(archive["runner.py"], undefined);
  assert.equal(archive["requirements.txt"], undefined);
  const readme = text(archive["README.txt"]);
  assert.ok(readme.includes("Rscript --vanilla runner.R < job.json > rerun.json"));
  assert.doesNotMatch(readme, /python|pip install|requirements\.txt/i);
  for (const version of Object.values(packages)) assert.ok(readme.includes(version));
  assert.match(text(archive["report.md"]), /jamovi/);
  const alternate = strToU8(text(runner).replaceAll("\r\n", "\n").replaceAll("\n", "\r\n"));
  const rebuilt = unzipSync(buildAnalysisArchive({ ...run, manifest: { ...manifest, runnerSha256: digest(alternate) } }, source, assets));
  assert.equal(digest(rebuilt["runner.R"]), digest(alternate));
  assert.throws(() => buildAnalysisArchive(run, source, { ...assets, runner: strToU8("changed") }), AnalysisArchiveConflict);
  for (const mismatch of [
    { runnerVersion: "1.0.1" }, { inputSha256: "0".repeat(64) },
    { parameters: { procedure: "descriptive", variables: [1] } },
    { packages: { python: "3.12.16", numpy: "2.5.5", scipy: "1.18.1" } },
    { packages: { ...packages, jmv: "" } },
  ]) {
    assert.throws(() => buildAnalysisArchive({ ...run, manifest: { ...manifest, ...mismatch } }, source, assets), AnalysisArchiveConflict);
  }
});

test("Etta explains associations from saved measures and preserves blocked reasons", () => {
  const parameters = { procedure: "pearson" as const, variables: [1, 2] as [number, number] };
  const run = { id: dataset.id, parameters,
    manifest: { schemaVersion: 1 as const, runnerVersion: "1.0.0", dataset: { id: dataset.id, revision: 1, sha256: dataset.sha256, parserVersion: 1 },
      parameters, columns: [{ id: 1, name: "Hours", type: "number" as const }, { id: 2, name: "Score", type: "number" as const }],
      packages: { python: "3.12.16", numpy: "2.5.5", scipy: "1.18.1" }, seed: null,
      inputSha256: "a".repeat(64), runnerSha256: "b".repeat(64), resultSha256: "c".repeat(64) },
    result: { status: "completed" as const, procedure: "pearson" as const,
      counts: { totalRows: 10, usedRows: 8, missingRows: 2, invalidRows: 0, otherGroupRows: 0 },
      metrics: { r: .72, pValue: .045, ciLower: .05, ciUpper: .94 }, warnings: [], assumptions: [], tables: [], chart: null, blockedReason: null } };
  const lines = explainAnalysis(run);
  assert.ok(lines.includes("The analysis used 8 of 10 records from the selected columns."));
  assert.ok(lines.some((line) => line.includes("r = 0.72")));
  assert.ok(lines.some((line) => line.includes("0.05 to 0.94")));
  assert.ok(lines.some((line) => line.includes("linear association")));
  assert.deepEqual(explainAnalysis({ ...run, result: { ...run.result, status: "blocked", metrics: {},
    blockedReason: { code: "constant-values", message: "The second column needs variation." } } }).slice(1), ["The second column needs variation."]);
});
