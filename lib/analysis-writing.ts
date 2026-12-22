import { procedureLabels, type AnalysisRun } from "./analysis-run.ts";
import { analysisMetricLabels, explainAnalysis, formatAnalysisMetric } from "./analysis-explanation.ts";
import { manuscriptTableAttrs } from "./manuscript-table.ts";
import type { Draft } from "./workflow.ts";

// Use only persisted worker output. No free-form prompt, pasted numbers or new model call.
export function prepareResults(run: AnalysisRun, datasetId: string) {
  const { result, manifest, parameters } = run;
  if (run.status !== "completed" || !result || result.status !== "completed" || result.blockedReason ||
      !manifest || manifest.dataset.id !== datasetId || manifest.dataset.revision !== run.dataset_revision ||
      !result.counts.usedRows || result.procedure !== parameters.procedure ||
      manifest.parameters.procedure !== parameters.procedure || manifest.columns.length !== parameters.variables.length ||
      !manifest.columns.every((column, i) => column.id === parameters.variables[i])) return null;
  const label = procedureLabels[result.procedure];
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
