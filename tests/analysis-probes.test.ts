import assert from "node:assert/strict";
import test from "node:test";
import { descriptiveJob, verifyAnalysisProbe, welchJob } from "../workers/analysis-probes.mjs";

const runner = "b".repeat(64);
const input = "c".repeat(64);
function response(job: typeof descriptiveJob | typeof welchJob) {
  const welch = job.parameters.procedure === "welch";
  const n = job.rows.length;
  return {
    manifest: { runnerSha256: runner, inputSha256: input, columns: job.columns, dataset: job.dataset,
      parameters: welch ? { ...job.parameters, alternative: "two-sided", confidenceLevel: 0.95 } : job.parameters },
    result: { status: "completed", blockedReason: null, procedure: job.parameters.procedure,
      counts: { totalRows: n, usedRows: n, invalidRows: 0, missingRows: 0, otherGroupRows: 0 },
      metrics: welch ? { meanDifference: 6, t: 1.8973665961, degreesOfFreedom: 5.4, pValue: 0.1119550034,
        ciLower: -1.9510792068, ciUpper: 13.9510792068 } : { mean: 2 },
      tables: welch ? [{ rows: [["15", 4, 78], ["25", 4, 72]] }] : [],
      warnings: welch ? [{ code: "small-sample" }] : [] },
  };
}

test("worker preflight requires completed results and every synthetic record", () => {
  for (const job of [descriptiveJob, welchJob]) {
    const reply = response(job);
    verifyAnalysisProbe(job, reply, runner, input);
    for (const change of [{ status: "blocked" }, { blockedReason: { code: "insufficient-data" } },
      { blockedReason: undefined }, { counts: { ...reply.result.counts, missingRows: 1 } }]) {
      assert.throws(() => verifyAnalysisProbe(job, { ...reply, result: { ...reply.result, ...change } }, runner, input), /complete/);
    }
    assert.throws(() => verifyAnalysisProbe(job, reply, runner, "d".repeat(64)), /manifest/);
    assert.throws(() => verifyAnalysisProbe(job, reply, "e".repeat(64), input), /manifest/);
  }
});

test("Welch preflight rejects swapped groups, wrong inference settings and missing cautions", () => {
  const reply = response(welchJob);
  const check = (change: object) => verifyAnalysisProbe(welchJob,
    { ...reply, result: { ...reply.result, ...change } }, runner, input);
  for (const wrong of [{ meanDifference: -6 }, { pValue: "0.1119550034" }, { degreesOfFreedom: 6 },
    { t: null }, { ciLower: undefined }, { ciUpper: NaN }]) {
    assert.throws(() => check({ metrics: { ...reply.result.metrics, ...wrong } }), /Welch metric/);
  }
  assert.throws(() => check({ tables: [{ rows: [["25", 4, 72], ["15", 4, 78]] }] }), /groups/);
  assert.throws(() => check({ warnings: [] }), /warning/);
  const manifest = { ...reply.manifest, parameters: { ...reply.manifest.parameters, confidenceLevel: 0.90 } };
  assert.throws(() => verifyAnalysisProbe(welchJob, { ...reply, manifest }, runner, input), /manifest/);
});
