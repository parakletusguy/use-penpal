import { isDeepStrictEqual } from "node:util";

export const descriptiveJob = {
  schemaVersion: 1,
  dataset: { id: "7ac1c30d-7928-4ef0-9c1f-905bda5b0b19", revision: 2, sha256: "a".repeat(64), parserVersion: 1 },
  parameters: { procedure: "descriptive", variables: [1] },
  columns: [{ id: 1, name: "Measurement", type: "number" }],
  rows: [[1], [2], [3]],
};

// Synthetic class sizes are categorical. Compare the first group's scores minus the second's.
export const welchJob = {
  schemaVersion: 1,
  dataset: { id: "8d31321f-a8d5-4051-b0fe-4a987cf8cc85", revision: 1, parserVersion: 1,
    sha256: "451f860fbab52a1488bcb9aeb4a7ad78475cc869194662e512e876de0d7cdd33" },
  parameters: { procedure: "welch", variables: [2, 1], groups: ["15", "25"] },
  columns: [{ id: 2, name: "assessment_score", type: "number" }, { id: 1, name: "class_size", type: "text" }],
  rows: [[72, "15"], [80, "15"], [76, "15"], [84, "15"], [68, "25"], [74, "25"], [70, "25"], [76, "25"]],
};

export function verifyAnalysisProbe(job, response, runnerHash, inputHash) {
  const { manifest, result } = response ?? {};
  const welch = job.parameters.procedure === "welch";
  const parameters = welch ? { ...job.parameters, alternative: "two-sided", confidenceLevel: 0.95 } : job.parameters;
  if (manifest?.runnerSha256 !== runnerHash || manifest.inputSha256 !== inputHash ||
      !isDeepStrictEqual(manifest.dataset, job.dataset) || !isDeepStrictEqual(manifest.columns, job.columns) ||
      !isDeepStrictEqual(manifest.parameters, parameters)) {
    throw new Error("Analysis worker manifest does not match the expected runner or submitted job.");
  }
  const counts = { totalRows: job.rows.length, usedRows: job.rows.length, missingRows: 0, invalidRows: 0, otherGroupRows: 0 };
  if (result?.procedure !== job.parameters.procedure || result.status !== "completed" ||
      result.blockedReason !== null || !isDeepStrictEqual(result.counts, counts)) {
    throw new Error("Analysis worker did not complete the " + job.parameters.procedure + " check with every row.");
  }
  if (!welch) {
    if (result.metrics?.mean !== 2) throw new Error("Analysis worker did not return the expected descriptive result.");
    return;
  }
  const expected = { meanDifference: 6, t: 6 / Math.sqrt(10), degreesOfFreedom: 5.4, pValue: 0.11195500342596126,
    ciLower: -1.9510792067883118, ciUpper: 13.951079206788311 };
  for (const [key, target] of Object.entries(expected)) {
    const value = result.metrics?.[key];
    if (!Number.isFinite(value) || Math.abs(value - target) > 1e-9) {
      throw new Error("Analysis worker returned an unexpected Welch metric: " + key + ".");
    }
  }
  if (!isDeepStrictEqual(result.tables?.[0]?.rows, [["15", 4, 78], ["25", 4, 72]]) ||
      !Array.isArray(result.warnings) || !result.warnings.some(warning => warning?.code === "small-sample")) {
    throw new Error("Analysis worker did not preserve the Welch groups and small-sample warning.");
  }
}
