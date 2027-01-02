import { z } from "zod";
import { analysisParameters, type AnalysisParameters } from "./analysis-job.ts";

export const procedureLabels: Record<AnalysisParameters["procedure"], string> = {
  descriptive: "Descriptive statistics", frequency: "Frequencies", "chi-square": "Chi-square test of independence",
  anova: "One-way Welch ANOVA", welch: "Welch t-test", "paired-t": "Paired t-test", "one-sample-t": "One-sample t-test",
  pearson: "Pearson correlation", "linear-regression": "Simple linear regression",
};
export const analysisRunInput = z.strictObject({ id: z.uuid(), revision: z.number().int().nonnegative().max(2_000_000_000), parameters: analysisParameters });
export type AnalysisRunInput = z.infer<typeof analysisRunInput>;

const finite = z.number().finite();
const count = z.number().int().min(0).max(10_000);
const label = z.string().min(1).max(4000);
const certificate = z.string().regex(/^[a-f0-9]{64}$/);
const note = z.strictObject({ code: z.string().min(1).max(80), message: z.string().min(1).max(450) });
const datum = z.union([label, finite, z.null()]);
const chart = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("histogram"), label, bins: z.array(z.strictObject({ left: finite, right: finite, count })).max(10) }),
  z.strictObject({ type: z.literal("bar"), label, categories: z.array(z.strictObject({ label, count })).max(50) }),
  z.strictObject({ type: z.literal("scatter"), xLabel: label, yLabel: label, pointsShown: count, totalPoints: count,
    points: z.array(z.tuple([finite, finite])).max(300) }),
]);
const statistics = z.strictObject({
  status: z.enum(["completed", "blocked"]), procedure: z.enum(Object.keys(procedureLabels) as [AnalysisParameters["procedure"], ...AnalysisParameters["procedure"][]]),
  counts: z.strictObject({ totalRows: count, usedRows: count, missingRows: count, invalidRows: count, otherGroupRows: count }),
  assumptions: z.array(z.string().min(1).max(450)).max(8), warnings: z.array(note).max(8), metrics: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,45}$/), finite.nullable()),
  tables: z.array(z.strictObject({ id: z.string().max(60), title: label, columns: z.array(label).min(1).max(21),
    rows: z.array(z.array(datum).max(21)).max(50) })).max(2), chart: chart.nullable(), blockedReason: note.nullable(),
}).superRefine(({ status, blockedReason, counts, tables, metrics }, context) => {
  if ((status === "blocked") !== Boolean(blockedReason) || (status === "blocked" && Object.keys(metrics).length > 0)
    || counts.totalRows !== counts.usedRows + counts.missingRows + counts.invalidRows + counts.otherGroupRows
    || tables.some((table) => table.rows.some((row) => row.length !== table.columns.length))) {
    context.addIssue({ code: "custom", message: "The worker returned an inconsistent result." });
  }
});

const runtimeVersion = z.string().max(32).regex(/^\d+(?:[.\-]\d+)*$/);
export const analysisWorkerResponse = z.strictObject({
  manifest: z.strictObject({ schemaVersion: z.literal(1), runnerVersion: z.string().max(32),
    dataset: z.strictObject({ id: z.uuid(), revision: z.number().int().nonnegative(), sha256: certificate, parserVersion: z.number().int().positive() }),
    parameters: z.record(z.string(), z.unknown()), columns: z.array(z.strictObject({ id: z.number().int().positive(), name: label,
      type: z.enum(["text", "number", "boolean", "date"]) })).min(1).max(2),
    packages: z.union([
      z.strictObject({ python: z.string().max(32), numpy: z.string().max(32), scipy: z.string().max(32) }),
      z.strictObject({ r: runtimeVersion, jmv: runtimeVersion, jmvcore: runtimeVersion, digest: runtimeVersion, jsonlite: runtimeVersion }),
    ]),
    seed: z.null(), inputSha256: certificate, runnerSha256: certificate, resultSha256: certificate }),
  result: statistics,
});
export type AnalysisWorkerResponse = z.infer<typeof analysisWorkerResponse>;
export type AnalysisRunStatus = "running" | "completed" | "blocked" | "failed";
export type AnalysisRunSummary = { id: string; status: AnalysisRunStatus; dataset_revision: number; parameters: AnalysisParameters;
  created_at: string; finished_at: string | null; error_code: "worker-unavailable" | "expired" | null };
export type AnalysisRun = AnalysisRunSummary & { manifest: AnalysisWorkerResponse["manifest"] | null; result: AnalysisWorkerResponse["result"] | null };
