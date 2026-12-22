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

// Use only persisted worker output. No free-form prompt, pasted numbers or new model call.
export function prepareResults(run: AnalysisRun, datasetId: string) {
  const { result, manifest, parameters } = run;
  if (run.status !== "completed" || !result || result.status !== "completed" || result.blockedReason ||
      !manifest || !matchesRecordedAnalysis(parameters, manifest) ||
      manifest.dataset.id !== datasetId || manifest.dataset.revision !== run.dataset_revision ||
      !result.counts.usedRows || result.procedure !== parameters.procedure) return null;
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
    table: rows.length && table.success ? table.data : null };
}
export type ResultsPreview = NonNullable<ReturnType<typeof prepareResults>>;

export function resultsBlocks(preview: ResultsPreview, includeTable: boolean): Draft["content"] {
  const paragraph = (text: string) => ({ type: "paragraph" as const, content: [{ type: "text" as const, text }] });
  return [paragraph(preview.summary),
    ...(includeTable && preview.table ? [{ type: "manuscriptTable" as const, attrs: preview.table }] : []),
    ...preview.warnings.map(warning => paragraph("Caution · " + warning)), paragraph(preview.source)];
}
