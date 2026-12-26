import type { AnalysisWorkerResponse } from "./analysis-run.ts";
import { isDeepStrictEqual } from "node:util";
import { supportsJamovi, type AnalysisJob } from "./analysis-job.ts";
import { matchesRecordedAnalysis } from "./analysis-writing.ts";

export function validJamoviOutput({ result, manifest }: AnalysisWorkerResponse) {
  const { procedure, metrics, counts } = result;
  if (manifest.parameters.engine !== "jamovi" || !("jmv" in manifest.packages) ||
      !supportsJamovi(procedure) || procedure !== manifest.parameters.procedure ||
      manifest.runnerVersion !== "jamovi-1.0.0" || result.chart !== null) return false;
  if (result.status === "blocked") return !result.tables.length && !Object.keys(metrics).length;
  if (!counts.usedRows || !result.assumptions.length) return false;
  const numeric = (keys: string[]) => keys.every(key => typeof metrics[key] === "number" && Number.isFinite(metrics[key]));
  if (procedure === "descriptive") return numeric(["mean", "median", "min", "max"]) && metrics.min! <= metrics.max! &&
    (counts.usedRows === 1 ? metrics.sd === null : numeric(["sd"]) && metrics.sd! >= 0);
  if (!numeric(["pValue"]) || metrics.pValue! < 0 || metrics.pValue! > 1) return false;
  if (procedure === "anova") return numeric(["fStatistic", "numeratorDF", "denominatorDF"]) &&
    metrics.fStatistic! >= 0 && metrics.numeratorDF! > 0 && metrics.denominatorDF! > 0;
  return numeric(["t", "degreesOfFreedom", "meanDifference", "ciLower", "ciUpper"]) &&
    metrics.degreesOfFreedom! > 0 && metrics.ciLower! <= metrics.meanDifference! && metrics.meanDifference! <= metrics.ciUpper!;
}

// Compare rounded JSON output to the submitted rows without rounding the
// observations first. Keep a correction for mixed-sign and high-offset inputs.
function mean(values: number[]) {
  let sum = 0, correction = 0;
  for (const value of values) {
    const next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum;
    sum = next;
  }
  return (sum + correction) / values.length;
}

function near(actual: number | null, expected: number, scale = 0) {
  return typeof actual === "number" && Number.isFinite(expected) &&
    Math.abs(actual - expected) <= Math.abs(expected) * 1e-9 + 8 * Number.EPSILON * scale;
}

// This checks the worker's accounting, method and direction against the input.
// It does not replace jmv's inferential calculations.
export function matchesJamoviJob(job: AnalysisJob, output: AnalysisWorkerResponse): boolean {
  const { manifest, result } = output;
  const p = job.parameters;
  if (p.engine !== "jamovi" || !validJamoviOutput(output) || !matchesRecordedAnalysis(p, manifest) ||
      !isDeepStrictEqual(manifest.dataset, job.dataset) || !isDeepStrictEqual(manifest.columns, job.columns)) return false;
  const { counts, metrics, tables } = result;
  const grouped = p.procedure === "welch" || p.procedure === "anova";
  const groups = new Map<string | boolean, number[]>();
  if (p.procedure === "welch") for (const label of p.groups) groups.set(label, []);
  let invalid = 0, missing = 0, other = 0;
  const values: number[] = [];
  for (const row of job.rows) {
    // Invalid takes precedence if a second selected value is missing.
    if (row.some(cell => cell !== null && typeof cell === "object")) { invalid++; continue; }
    if (row.includes(null)) { missing++; continue; }
    const [score, second] = row;
    if (typeof score !== "number") return false;
    if (grouped) {
      if (typeof second !== "string" && typeof second !== "boolean") return false;
      if (!groups.has(second)) {
        if (p.procedure === "welch") { other++; continue; }
        groups.set(second, []);
      }
      groups.get(second)!.push(score);
    }
    if (p.procedure === "paired-t") {
      if (typeof second !== "number") return false;
      values.push(score - second);
    } else values.push(score);
  }

  const n = values.length;
  const warns = (code: string) => result.warnings.some(warning => warning.code === code);
  if (counts.totalRows !== job.rows.length || counts.usedRows !== n || counts.invalidRows !== invalid ||
      counts.missingRows !== missing || counts.otherGroupRows !== other ||
      warns("incomplete-records") !== (missing + invalid > 0) || warns("other-groups") !== (other > 0)) return false;
  if (result.status === "blocked") return Boolean(result.blockedReason);
  const metricCount = Object.keys(metrics).length;
  const peak = (sample: number[]) => sample.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
  if (p.procedure === "descriptive") {
    const sorted = values.sort((a, b) => a - b);
    const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
    return metricCount === 5 && !tables.length && near(metrics.min, sorted[0]) && near(metrics.max, sorted[n - 1]) &&
      near(metrics.median, median) && near(metrics.mean, mean(values), peak(values)) &&
      (n === 1 || (metrics.sd === 0) === (sorted[0] === sorted[n - 1]));
  }

  const samples = Array.from(groups.values());
  if (n < 2 || warns("small-sample") !== (grouped ? samples.some(sample => sample.length < 10) : n < 10)) return false;
  if (grouped) {
    const table = tables[0];
    if (groups.size < 2 || groups.size > 20 || tables.length !== 1 || table.id !== "groups" ||
        !isDeepStrictEqual(table.columns, ["Group", "N", "Mean"]) || table.rows.length !== groups.size) return false;
    let i = 0;
    for (const [label, sample] of groups) {
      const [name, size, average] = table.rows[i++];
      if (sample.length < 2 || !sample.some(x => x !== sample[0]) || name !== String(label) || size !== sample.length ||
          typeof average !== "number" || !near(average, mean(sample), peak(sample))) return false;
    }
    // For normalized Welch weights w, sum(1 - w) = k - 1. Bounding
    // sum((1 - w)^2 / (n_i - 1)) by Cauchy–Schwarz and the smallest
    // group gives these limits. With two groups they also apply to Welch's t.
    const k = groups.size;
    const smallest = Math.min(...samples.map(sample => sample.length));
    const lower = (k + 1) * (smallest - 1) / 3;
    const upper = (k + 1) * (n - k) / (3 * (k - 1));
    const df = p.procedure === "anova" ? metrics.denominatorDF! : metrics.degreesOfFreedom!;
    if (df < lower - 1e-9 || df > upper + 1e-9) return false;
    if (p.procedure === "anova") return metricCount === 4 && metrics.numeratorDF === k - 1;
  } else if (tables.length || metrics.degreesOfFreedom !== n - 1 || !values.some(x => x !== values[0])) return false;

  const difference = grouped ? mean(samples[0]) - mean(samples[1]) :
    mean(values) - (p.procedure === "one-sample-t" ? p.nullMean : 0);
  return metricCount === 6 && near(metrics.meanDifference, difference, peak(values)) &&
    Math.sign(metrics.t!) === Math.sign(metrics.meanDifference!) &&
    near((metrics.ciLower! + metrics.ciUpper!) / 2, metrics.meanDifference!,
      Math.max(Math.abs(metrics.ciLower!), Math.abs(metrics.ciUpper!)));
}
