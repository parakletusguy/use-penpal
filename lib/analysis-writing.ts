import { analysisWorkerResponse, procedureLabels, type AnalysisRun } from "./analysis-run.ts";
import { analysisParameters, type AnalysisParameters } from "./analysis-job.ts";
import { analysisMetricLabels, explainAnalysis, formatAnalysisMetric } from "./analysis-explanation.ts";
import { manuscriptTableAttrs } from "./manuscript-table.ts";
import type { Draft } from "./workflow.ts";

// The run stores the submitted choices. The manifest also records fixed options
// used by both supported Python releases and the jamovi adapter.
export function matchesRecordedAnalysis(input: AnalysisParameters, manifest: NonNullable<AnalysisRun["manifest"]>) {
  const parsed = analysisParameters.safeParse(input);
  if (!parsed.success) return false;
  const { engine, procedure, variables } = parsed.data;
  const jamovi = engine === "jamovi";
  if (jamovi ? manifest.runnerVersion !== "jamovi-1.0.0" : !["1.0.0", "1.0.1"].includes(manifest.runnerVersion)) return false;
  const runtime = analysisWorkerResponse.shape.manifest.shape.packages.safeParse(manifest.packages);
  if (!runtime.success || ("jmv" in runtime.data) !== jamovi ||
      manifest.columns.length !== variables.length ||
      !manifest.columns.every((column, index) => column.id === variables[index])) return false;
  const options = procedure === "chi-square" ? { continuityCorrection: false } :
    ["descriptive", "frequency", "anova"].includes(procedure) ? {} : { alternative: "two-sided", confidenceLevel: 0.95 };
  const expected = { ...parsed.data, ...options };
  const recorded = manifest.parameters;
  return Object.keys(recorded).length === Object.keys(expected).length && Object.entries(expected).every(([key, value]) => {
    const actual = recorded[key];
    // Both ordered arrays matter: reversing variables or groups can reverse the reported effect.
    return Array.isArray(value) ? Array.isArray(actual) && actual.length === value.length &&
      value.every((item, i) => item === actual[i]) : actual === value;
  });
}

// Validate the whole distribution before offering either insertion or CSV.
function savedFrequencies(result: NonNullable<AnalysisRun["result"]>) {
  if (result.procedure !== "frequency") return null;
  const [table] = result.tables;
  if (result.tables.length !== 1 || table.id !== "frequency" || table.columns.length !== 3 ||
      table.columns[0] !== "Value" || table.columns[1] !== "Count" || table.columns[2] !== "Share" ||
      !table.rows.length || table.rows.length !== result.metrics.distinctValues) return null;
  const labels = new Set<string>();
  let total = 0;
  for (const row of table.rows) {
    const [label, count, share] = row;
    // Both worker versions store the unrounded fraction, using only complete records.
    if (row.length !== 3 || typeof label !== "string" || !label.trim() || labels.has(label) ||
        typeof count !== "number" || !Number.isSafeInteger(count) || count <= 0 ||
        share !== count / result.counts.usedRows) return null;
    labels.add(label);
    total += count;
  }
  return total === result.counts.usedRows ? table : null;
}

// Keep the category order and precision. The manuscript limit includes the
// header, so never shorten the distribution to make it fit.
function frequencyPreview(table: ReturnType<typeof savedFrequencies>, caption: string) {
  if (!table) return null;
  const parsed = manuscriptTableAttrs.safeParse({
    caption, firstRowHeader: true, rows: [table.columns, ...table.rows.map(row => row.map(String))],
  });
  return parsed.success ? parsed.data : null;
}

// Use only persisted worker output. No free-form prompt, pasted numbers or new model call.
function completedResult(run: AnalysisRun, datasetId: string) {
  const { result, manifest, parameters } = run;
  if (run.status !== "completed" || !result || result.status !== "completed" || result.blockedReason ||
      !manifest || !matchesRecordedAnalysis(parameters, manifest) ||
      manifest.dataset.id !== datasetId || manifest.dataset.revision !== run.dataset_revision ||
      !result.counts.usedRows || result.procedure !== parameters.procedure) return null;
  return result;
}

export function frequencyOutput(run: AnalysisRun, datasetId: string) {
  const result = completedResult(run, datasetId);
  return result && savedFrequencies(result);
}

export function prepareResults(run: AnalysisRun, datasetId: string) {
  const { parameters } = run;
  const result = completedResult(run, datasetId);
  if (!result) return null;
  const distribution = savedFrequencies(result);
  const label = procedureLabels[result.procedure] + (parameters.engine === "jamovi" ? " (jamovi)" : "");
  const summary = explainAnalysis(run).join(" ");
  const source = "Analysis run " + run.id + " · " + label + " · " +
    (run.dataset_revision === 0 ? "Original dataset settings" : "Dataset revision " + run.dataset_revision);
  const rows = Object.entries(result.metrics).map(([key, value]) =>
    [analysisMetricLabels[key] ?? key, formatAnalysisMetric(key, value)]);
  const table = manuscriptTableAttrs.safeParse({
    caption: label + " · Run " + run.id, firstRowHeader: true,
    rows: [["Statistic", "Value"], ...rows],
  });
  return { id: run.id, datasetId, label, summary, source, assumptions: result.assumptions,
    warnings: result.warnings.map(({ message }) => message),
    ...(result.procedure === "frequency"
      ? { frequencyCsv: Boolean(distribution), frequencyTable: frequencyPreview(distribution, label + " by category · Run " + run.id) } : {}),
    table: rows.length && table.success ? table.data : null };
}
export type ResultsPreview = NonNullable<ReturnType<typeof prepareResults>>;

// Retain the original two-column table for existing drafts and callers.
// A category label may identify a person. Include it only on explicit selection.
export type ResultsTableChoice = boolean | "frequency";
export function selectedResultsTable(preview: ResultsPreview, choice: ResultsTableChoice) {
  return choice === "frequency" ? preview.frequencyTable : choice ? preview.table : null;
}

export function resultsBlocks(preview: ResultsPreview, includeTable: ResultsTableChoice): Draft["content"] {
  const table = selectedResultsTable(preview, includeTable);
  const paragraph = (text: string) => ({ type: "paragraph" as const, content: [{ type: "text" as const, text }] });
  return [paragraph(preview.summary),
    ...(table ? [{ type: "manuscriptTable" as const, attrs: table }] : []),
    ...preview.warnings.map(warning => paragraph("Caution · " + warning)), paragraph(preview.source)];
}
