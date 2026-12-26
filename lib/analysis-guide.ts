import { supportsJamovi, type AnalysisParameters } from "./analysis-job.ts";
import type { AnalysisRun } from "./analysis-run.ts";
import { matchesRecordedAnalysis } from "./analysis-writing.ts";
import { datasetColumnLabel, type DatasetColumnSetting } from "./dataset.ts";

type Procedure = AnalysisParameters["procedure"];
type Role = "number" | "category" | "any";
type Guide = { goal: string; inputs: [Role, Role?]; setup: string };

export type AnalysisEngine = "python" | "jamovi";
type Availability = { available: boolean; jamoviAvailable?: boolean };

export function engineOnline(availability: Availability | undefined, engine: AnalysisEngine) {
  return engine === "jamovi" ? availability?.jamoviAvailable === true : engine === "python" && availability?.available === true;
}

export function supportsMethod(engine: AnalysisEngine, procedure: Procedure) {
  return engine === "jamovi" ? supportsJamovi(procedure) : engine === "python" && procedure !== "anova";
}

export function matchesRunEngine(run: AnalysisRun, expected?: AnalysisEngine) {
  const engine = run.parameters.engine ?? "python";
  if ((expected && engine !== expected) || !supportsMethod(engine, run.parameters.procedure)) return false;
  if (!run.manifest) return run.status === "running" || run.status === "failed";
  return (run.status === "completed" || run.status === "blocked") && run.result?.status === run.status &&
    run.result.procedure === run.parameters.procedure && run.dataset_revision === run.manifest.dataset.revision &&
    matchesRecordedAnalysis(run.parameters, run.manifest);
}

export const analysisGuide: Record<Procedure, Guide> = {
  descriptive: {
    goal: "Summarize a measurement", inputs: ["number"],
    setup: "Choose one numeric column. Check for extreme values when comparing the mean and median.",
  },
  frequency: {
    goal: "Count responses and percentages", inputs: ["any"],
    setup: "Choose one column with up to 50 distinct values. Percentages use complete records.",
  },
  "chi-square": {
    goal: "Test whether two categorical variables are associated", inputs: ["category", "category"],
    setup: "Choose two Text or Boolean columns with one independent observation per row. Inspect the expected counts.",
  },
  anova: {
    goal: "Compare several independent groups", inputs: ["number", "category"],
    setup: "Choose a numeric outcome and a Text or Boolean grouping column. All 2–20 groups enter the test. Each needs at least two observations and some variation in the outcome.",
  },
  welch: {
    goal: "Compare two independent groups", inputs: ["number", "category"],
    setup: "Choose a numeric outcome first and a Text or Boolean grouping column. Each person or unit should belong to one group only.",
  },
  "paired-t": {
    goal: "Compare paired measurements", inputs: ["number", "number"],
    setup: "Put each pair, such as before and after scores for one person, on the same row in two numeric columns. PenPal subtracts the second value from the first.",
  },
  "one-sample-t": {
    goal: "Compare a mean with a target", inputs: ["number"],
    setup: "Choose one numeric column of independent observations. Enter a fixed comparison mean in the same units.",
  },
  pearson: {
    goal: "Measure a linear relationship", inputs: ["number", "number"],
    setup: "Choose two numeric columns with one independent pair per row. Inspect the scatter plot for curves and outliers.",
  },
  "linear-regression": {
    goal: "Model an outcome with one predictor", inputs: ["number", "number"],
    setup: "Choose a numeric predictor and a numeric outcome. Check that a straight line fits the relationship and inspect residuals.",
  },
};

// Column types constrain the controls. Only the researcher can identify the study design.
export function analysisColumns(settings: DatasetColumnSetting[], procedure: Procedure, first = "") {
  const columns = settings.flatMap((column, index) => column.included
    ? [{ id: index + 1, name: datasetColumnLabel(column), type: column.type }] : []);
  const candidates = (role: Role) => columns.filter(({ type }) => role === "any" ||
    (role === "category" ? type === "text" || type === "boolean" : type === "number"));
  const [a, b] = analysisGuide[procedure].inputs;
  const firstColumns = candidates(a);
  const options = b ? candidates(b) : [];
  const missing = !firstColumns.length || Boolean(b && options.length < (a === b ? 2 : 1));
  const secondColumns = options.filter(({ id }) => String(id) !== first);
  return { firstColumns, secondColumns, paired: Boolean(b), missing };
}
