import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { strToU8, zipSync } from "fflate";
import { analysisMetricLabels, explainAnalysis, formatAnalysisMetric } from "./analysis-explanation.ts";
import { matchesRecordedAnalysis } from "./analysis-writing.ts";
import { encodeAnalysisJob, packAnalysisJob } from "./analysis-job.ts";
import { analysisWorkerResponse, procedureLabels, type AnalysisRun } from "./analysis-run.ts";
import { evaluateDatasetCell, inspectDataset, type DatasetColumnSetting, type DatasetContent, type DatasetSummary } from "./dataset.ts";

import { csvLine, type Cell } from "./spreadsheet-csv.ts";
type DatasetSource = { dataset: DatasetSummary; content: DatasetContent; settings: DatasetColumnSetting[] };
const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const asJson = (value: unknown) => strToU8(JSON.stringify(value, null, 2) + "\n");
const csv = (rows: Cell[][]) => strToU8(rows.map(csvLine).join("\r\n") + "\r\n");

export function cleanedDatasetCsv(content: DatasetContent, settings: DatasetColumnSetting[], ids?: number[]) {
  const columns = (ids ?? settings.map((_, index) => index + 1)).flatMap(id => {
    const setting = settings[id - 1];
    return setting.included ? [{ setting, index: id - 1 }] : [];
  });
  const header = csvLine(columns.map(({ setting }) => setting.name));
  const rows = content.rows.map(({ cells }) => csvLine(columns.map(({ setting, index }) => {
    const cell = evaluateDatasetCell(cells[index], setting);
    return cell.state === "valid" ? cell.value : null;
  })));
  return strToU8([header, ...rows].join("\r\n") + "\r\n");
}

export function analysisManifest(run: AnalysisRun) {
  if (!run.manifest || !run.result) return null;
  return { runId: run.id, savedAt: run.finished_at, ...run.manifest, warnings: run.result.warnings };
}

const markdown = (text: string) => text.replace(/[\\`*_{}[\]()<>~|]/g, "\\$&").replace(/\r?\n/g, " ");

function report(run: AnalysisRun) {
  const { result, manifest } = run;
  if (!result || !manifest) throw new Error("Missing saved analysis result.");
  const metrics = Object.entries(result.metrics).map(([key, value]) =>
    `| ${markdown(analysisMetricLabels[key] ?? key)} | ${formatAnalysisMetric(key, value)} |`);
  return [
    `# ${procedureLabels[run.parameters.procedure]}`,
    "",
    `- Run ID \`${run.id}\``,
    `- Dataset revision ${run.dataset_revision}`,
    ...(run.parameters.engine === "jamovi" ? ["- Engine · jamovi (jmv in R)"] : []),
    `- Columns ${manifest.columns.map(({ name }) => markdown(name)).join(" · ")}`,
    `- Result ${result.status === "completed" ? "Completed" : "Blocked"}`,
    "",
    "## Etta’s explanation",
    "",
    ...explainAnalysis(run).flatMap((line) => [markdown(line), ""]),
    "## Records",
    "",
    `- Used ${result.counts.usedRows} of ${result.counts.totalRows}`,
    `- Missing ${result.counts.missingRows}`,
    `- Invalid ${result.counts.invalidRows}`,
    `- Outside the selected groups ${result.counts.otherGroupRows}`,
    ...(metrics.length ? ["", "## Results", "", "| Measure | Value |", "| --- | ---: |", ...metrics] : []),
    "",
    "## Assumptions and cautions",
    "",
    ...result.assumptions.map((item) => "- " + markdown(item)),
    ...result.warnings.map(({ message }) => "- " + markdown(message)),
    "",
    "The manifest records the dataset and input hashes, exact procedure settings, package versions, and the worker result hash.",
    "",
  ].join("\n");
}

export class AnalysisArchiveConflict extends Error {}

export function analysisRunnerFile(version: string) {
  if (version === "1.0.1") return "runner.py";
  if (version === "1.0.0") return "runner-1.0.0.py";
  if (version === "jamovi-1.0.0") return "runner.R";
  throw new AnalysisArchiveConflict("The script for this runner version is unavailable.");
}

export function buildAnalysisArchive(run: AnalysisRun, source: DatasetSource,
  assets: { runner: Uint8Array; requirements: Uint8Array }, scope: "all" | "selected" = "all") {
  const manifest = analysisManifest(run);
  if (!manifest || !run.result) throw new AnalysisArchiveConflict("This run has no saved result to export.");
  const jamovi = run.parameters.engine === "jamovi";
  // Inference manifests also record derived options such as confidenceLevel.
  if ((analysisRunnerFile(manifest.runnerVersion) === "runner.R") !== jamovi ||
      manifest.parameters.engine !== run.parameters.engine || run.result.procedure !== run.parameters.procedure ||
      !Object.entries(run.parameters).every(([key, value]) => isDeepStrictEqual(manifest.parameters[key], value))) {
    throw new AnalysisArchiveConflict("The saved engine or settings do not match this analysis.");
  }
  const { dataset, content, settings } = source;
  const input = packAnalysisJob(dataset, run.dataset_revision, content, settings, run.parameters);
  const job = encodeAnalysisJob(input);
  if (scope === "selected" && (!run.manifest || !matchesRecordedAnalysis(run.parameters, run.manifest) ||
      !isDeepStrictEqual(input.columns, manifest.columns) || !isDeepStrictEqual(input.dataset, manifest.dataset))) {
    throw new AnalysisArchiveConflict("The recorded columns do not match the analysis input.");
  }
  if (digest(job) !== manifest.inputSha256) throw new AnalysisArchiveConflict("The saved run input could not be reproduced from this dataset revision.");
  let runner = assets.runner;
  if (digest(runner) !== manifest.runnerSha256) {
    // Earlier checkouts could use either line ending. Package only the exact bytes recorded by the worker.
    const lf = Buffer.from(runner).toString("latin1").replaceAll("\r\n", "\n");
    const recordedRunner = [lf, lf.replaceAll("\n", "\r\n")]
      .map((script) => Buffer.from(script, "latin1"))
      .find((script) => digest(script) === manifest.runnerSha256);
    if (!recordedRunner) throw new AnalysisArchiveConflict("The script for this runner version is unavailable.");
    runner = recordedRunner;
  }
  const runtime: Record<string, Uint8Array> = {};
  const versions = analysisWorkerResponse.shape.manifest.shape.packages.safeParse(manifest.packages);
  if (!versions.success) throw new AnalysisArchiveConflict("The saved runtime versions are incomplete.");
  const packages = versions.data;
  let instructions: string[];
  if ("r" in packages) {
    if (!jamovi) throw new AnalysisArchiveConflict("The saved runtime does not match this analysis.");
    runtime["runner.R"] = runner;
    runtime["R-versions.json"] = asJson(packages);
    instructions = [
      "Use R " + packages.r + " with the following recorded package versions in a separate R library.",
      "jmv " + packages.jmv + ", jmvcore " + packages.jmvcore + ", jsonlite " + packages.jsonlite + ", digest " + packages.digest + ".",
      "R-versions.json records these versions. Install the packages and their dependencies before going offline.",
      "From the extracted folder, use a shell with input redirection to reproduce this jamovi analysis.",
      "Rscript --vanilla runner.R < job.json > rerun.json",
    ];
  } else {
    if (jamovi) throw new AnalysisArchiveConflict("The saved runtime does not match this analysis.");
    const dependencies = new TextDecoder().decode(assets.requirements).split(/\r?\n/);
    if (!(["numpy", "scipy"] as const).every(dependency =>
      dependencies.some(line => line.split(/\s+/)[0] === `${dependency}==${packages[dependency]}`))) {
      throw new AnalysisArchiveConflict("The dependency lock for this runner version is unavailable.");
    }
    runtime["runner.py"] = runner;
    runtime["requirements.txt"] = assets.requirements;
    instructions = [
      "Use the Python release recorded in manifest.json with the hash-pinned requirements.txt.",
      "Install with python -m pip install --require-hashes -r requirements.txt.",
      "Run python runner.py < job.json > rerun.json in a shell with input redirection.",
    ];
  }
  const { dictionary } = inspectDataset(content, settings);
  const ids = scope === "selected" ? input.columns.map(({ id }) => id) : undefined;
  // Derive both the header and the rows from the exported columns of this saved revision.
  const retained = (ids ? ids.map(id => dictionary[id - 1]) : dictionary).flatMap(({ column, missing, invalid }) => {
    const setting = settings[column - 1];
    if (!setting.included) return [];
    const unit = setting.type === "number" ? setting.unit : undefined;
    return [{ column, name: setting.name, type: setting.type, missing, invalid, unit }];
  });
  const withUnits = retained.some(({ unit }) => Boolean(unit));
  const header = ["Column ID", "Cleaned name", "Type", "Missing cells", "Invalid cells", ...(withUnits ? ["Unit"] : [])];
  const quality = retained.map(({ column, name, type, missing, invalid, unit }) =>
    [column, name, type, missing, invalid, ...(withUnits ? [unit ?? null] : [])]);
  const files: Record<string, Uint8Array> = {
    "job.json": job,
    ...runtime,
    "cleaned-data.csv": cleanedDatasetCsv(content, settings, ids),
    "column-dictionary.csv": csv([header, ...quality]),
    "results.json": asJson(run.result),
    "report.md": strToU8(report(run)),
    "README.txt": strToU8([
      "PenPal analysis reproduction package", "",
      ...instructions,
      "The rerun manifest contains the worker result hash and exact package versions.",
      "Compare numerical results within the precision of the recorded runtime.", "",
      ...(ids ? [
        "The cleaned CSV and dictionary include only the columns used by this run, in analysis order.",
        "Column IDs refer to the original dataset. All input rows are included, even those excluded from the results.",
        "Labels and values can still identify people. Check all files before sharing.",
      ] : ["The cleaned CSV includes every retained column in the selected dataset revision."]),
      "Missing and invalid cells appear blank. The column dictionary records separate totals.",
      ...(withUnits ? [
        "The Unit column records units declared for numeric columns in this dataset revision. A blank means no unit was recorded.",
        "Match the cleaned CSV headers to Cleaned name. Analysis labels include declared units in parentheses.",
        "Unit labels do not convert values. Check that measurements use compatible units before comparing them.",
      ] : []),
      "Spreadsheet-facing exports prefix formula-like text with an apostrophe.",
      "job.json preserves the exact analysis input and the distinction between missing and invalid values.",
      "results.json is a formatted copy of the saved result. Its file hash is listed under files in the manifest.",
      "resultSha256 identifies the worker’s canonical numeric result encoding.", "",
    ].join("\n")),
  };
  for (const [index, table] of run.result.tables.entries()) files[`table-${index + 1}.csv`] = csv([table.columns, ...table.rows]);
  files["manifest.json"] = asJson({ ...manifest, files: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, digest(value)])) });
  return zipSync(files, { level: 6, mtime: new Date(2020, 0, 1) });
}

export function streamExport(bytes: Uint8Array) {
  let position = 0;
  return new ReadableStream<Uint8Array>({ pull(controller) {
    const next = Math.min(position + 64 * 1024, bytes.length);
    if (next > position) controller.enqueue(bytes.subarray(position, next));
    position = next;
    if (position === bytes.length) controller.close();
  } });
}
