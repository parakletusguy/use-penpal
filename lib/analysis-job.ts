import { z } from "zod";
import { datasetColumnLabel, evaluateDatasetCell, type DatasetColumnSetting, type DatasetContent, type DatasetSummary } from "./dataset.ts";

const columnId = z.number().int().min(1).max(80);
const pair = z.tuple([columnId, columnId]).refine(([first, second]) => first !== second, "Choose two different columns.");
const groupValue = z.union([z.string().min(1).max(4000).refine((value) => value.isWellFormed() && !value.includes("\0")), z.boolean()]);
const jamoviMethods = new Set(["descriptive", "one-sample-t", "paired-t", "welch", "anova"]);
export const analysisParameters = z.discriminatedUnion("procedure", [
  z.strictObject({ engine: z.literal("jamovi").optional(), procedure: z.enum(["descriptive", "frequency"]), variables: z.tuple([columnId]) }),
  z.strictObject({ engine: z.literal("jamovi").optional(), procedure: z.enum(["chi-square", "paired-t", "pearson", "linear-regression"]), variables: pair }),
  z.strictObject({ engine: z.literal("jamovi"), procedure: z.literal("anova"), variables: pair }),
  z.strictObject({ engine: z.literal("jamovi").optional(), procedure: z.literal("one-sample-t"), variables: z.tuple([columnId]), nullMean: z.number().min(-1e100).max(1e100) }),
  z.strictObject({ engine: z.literal("jamovi").optional(), procedure: z.literal("welch"), variables: pair,
    groups: z.tuple([groupValue, groupValue]).refine(([first, second]) => first !== second, "Choose two different groups.") }),
]).refine((input) => input.engine !== "jamovi" || jamoviMethods.has(input.procedure), "Choose a method available with jamovi.");
export type AnalysisParameters = z.infer<typeof analysisParameters>;
export function supportsJamovi(procedure: AnalysisParameters["procedure"]): boolean {
  return jamoviMethods.has(procedure);
}
export const analysisInputLimit = 6 * 1024 * 1024;
export type AnalysisJob = ReturnType<typeof packAnalysisJob>;
const numericFirst = new Set<AnalysisParameters["procedure"]>(["descriptive", "anova", "one-sample-t", "welch", "paired-t", "pearson", "linear-regression"]);
const numericSecond = new Set<AnalysisParameters["procedure"]>(["paired-t", "pearson", "linear-regression"]);
const categorical = (column: DatasetColumnSetting) => column.type === "text" || column.type === "boolean";

export function pairedUnitProblem(first?: DatasetColumnSetting, second?: DatasetColumnSetting) {
  if (!first || !second || first.unit === second.unit) return null;
  return "Paired measurements need the same unit. Check both columns and convert the source values if necessary. Changing a unit label does not convert the data.";
}

export function packAnalysisJob(dataset: DatasetSummary, revision: number, content: DatasetContent, settings: DatasetColumnSetting[], input: AnalysisParameters) {
  const parameters = analysisParameters.parse(input);
  const variables = parameters.variables.map((id) => ({ id, setting: settings[id - 1] }));
  if (variables.some(({ setting }) => !setting?.included)) throw new Error("Choose included columns from this dataset revision.");
  const [first, second] = variables.map(({ setting }) => setting);
  if ((numericFirst.has(parameters.procedure) && first.type !== "number") ||
      (numericSecond.has(parameters.procedure) && second.type !== "number") ||
      (parameters.procedure === "chi-square" && (!categorical(first) || !categorical(second))) ||
      (parameters.procedure === "anova" && !categorical(second)) ||
      (parameters.procedure === "welch" && (!categorical(second) ||
        parameters.groups.some((group) => typeof group !== (second.type === "text" ? "string" : "boolean"))))) {
    throw new Error("The selected column types do not fit this analysis.");
  }
  if (parameters.procedure === "paired-t") {
    const problem = pairedUnitProblem(first, second);
    if (problem) throw new Error(problem);
  }
  return {
    schemaVersion: 1 as const,
    dataset: { id: dataset.id, revision, sha256: dataset.sha256, parserVersion: dataset.parser_version }, parameters,
    columns: variables.map(({ id, setting }) => ({ id, name: datasetColumnLabel(setting), type: setting.type })),
    rows: content.rows.map(({ cells }) => variables.map(({ id, setting }) => {
      const cell = evaluateDatasetCell(cells[id - 1], setting);
      return cell.state === "valid" ? cell.value : cell.state === "invalid" ? { invalid: true as const } : null;
    })),
  };
}

export function encodeAnalysisJob(job: AnalysisJob) {
  const bytes = new TextEncoder().encode(JSON.stringify(job));
  if (bytes.length > analysisInputLimit) throw new Error("The analysis input exceeds six MiB. Choose smaller fields.");
  return bytes;
}
