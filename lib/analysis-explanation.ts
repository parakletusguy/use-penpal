import type { AnalysisRun } from "./analysis-run.ts";

export const analysisMetricLabels: Record<string, string> = {
  mean: "Mean", median: "Median", sd: "Sample standard deviation", min: "Minimum", max: "Maximum", q1: "First quartile",
  q3: "Third quartile", distinctValues: "Distinct values", chiSquare: "Chi-square", degreesOfFreedom: "Degrees of freedom",
  pValue: "p-value", cramersV: "Cramér’s V", t: "t-statistic", meanDifference: "Mean difference", ciLower: "95% CI lower bound",
  ciUpper: "95% CI upper bound", r: "Pearson r", slope: "Slope", intercept: "Intercept", rSquared: "R²",
  fStatistic: "Welch F", numeratorDF: "Numerator degrees of freedom", denominatorDF: "Denominator degrees of freedom",
  slopeSE: "Slope standard error", residualSD: "Residual standard deviation",
};
const number = new Intl.NumberFormat("en", { maximumSignificantDigits: 7 });
export const formatAnalysisNumber = (value: number) => value !== 0 && Math.abs(value) < 0.0001 ? value.toExponential(5) : number.format(value);
export const formatAnalysisMetric = (key: string, value: number | null) => value === null ? "Unavailable"
  : key === "pValue" && value === 0 ? "Recorded as zero at runner precision" : formatAnalysisNumber(value);

export const frequencyExplanation = "The saved run reports counts and shares of the records used.";

type Saved = Pick<AnalysisRun, "id" | "parameters" | "result" | "manifest">;

export function explainAnalysis(run: Saved) {
  const { result, manifest } = run;
  if (!result || !manifest || result.procedure !== run.parameters.procedure) return [];
  const { counts, metrics, procedure, blockedReason } = result;
  const lines = [`The analysis used ${counts.usedRows} of ${counts.totalRows} records from the selected columns.`];
  if (blockedReason) return [...lines, blockedReason.message];
  const [first, second] = manifest.columns.map(({ name }) => `“${name}”`);
  const format = (name: string) => typeof metrics[name] === "number" ? formatAnalysisNumber(metrics[name]) : null;
  const mean = format("mean"), median = format("median"), distinct = format("distinctValues");
  const chiSquare = format("chiSquare"), df = format("degreesOfFreedom");
  const correlation = format("r"), slope = format("slope"), rSquared = format("rSquared");
  const change = format("meanDifference");
  const lower = format("ciLower"), upper = format("ciUpper"), probability = format("pValue");
  switch (procedure) {
    case "descriptive":
      if (mean && median) lines.push(`${first} had a mean of ${mean} and a median of ${median}.`);
      break;
    case "frequency":
      if (distinct) lines.push(`${first} had ${distinct} distinct observed values. ${frequencyExplanation}`);
      break;
    case "chi-square":
      if (chiSquare && df) lines.push(`The test of independence for ${first} and ${second} returned χ² = ${chiSquare} with ${df} degrees of freedom.`);
      lines.push("Interpret the result as evidence about an association between these categories. Review the expected counts before reporting it.");
      break;
    case "pearson":
      if (correlation) lines.push(`The Pearson correlation between ${first} and ${second} was r = ${correlation}.`);
      lines.push("Interpret the coefficient as a measure of linear association. A causal claim requires a study design that supports it.");
      break;
    case "linear-regression":
      if (slope) lines.push(`The fitted change in ${second} per unit of ${first} was ${slope} in the outcome’s units.`);
      if (rSquared) lines.push(`The model’s R² was ${rSquared} on these records.`);
      lines.push("The slope describes an association in the fitted model. A causal claim requires a study design that supports it.");
      break;
    case "anova": {
      const f = format("fStatistic"), df1 = format("numeratorDF"), df2 = format("denominatorDF");
      if (f && df1 && df2) lines.push(`One-way Welch ANOVA compared mean ${first} across ${second} groups, F(${df1}, ${df2}) = ${f}.`);
      lines.push("The overall test alone cannot identify which groups differ.");
      break;
    }
    case "welch":
      if (change && run.parameters.procedure === "welch") {
        const [a, b] = run.parameters.groups;
        lines.push(`The difference in mean ${first}, calculated as group “${a}” minus group “${b}”, was ${change}.`);
      }
      break;
    case "paired-t":
      if (change) lines.push(`The mean within-row difference, calculated as ${first} minus ${second}, was ${change}.`);
      break;
    case "one-sample-t":
      if (change && run.parameters.procedure === "one-sample-t") {
        lines.push(`The mean of ${first} minus the comparison mean of ${formatAnalysisNumber(run.parameters.nullMean)} was ${change}.`);
      }
      break;
  }
  if (lower && upper) lines.push(`The 95% confidence interval for the estimate was ${lower} to ${upper}.`);
  if (probability) lines.push(metrics.pValue === 0 ? "The p-value was recorded as zero at the runner’s numeric precision."
    : `The test returned p = ${probability}. Read it alongside the estimate and assumptions.`);
  return lines;
}
