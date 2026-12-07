import assert from "node:assert/strict";
import test from "node:test";
import { scoreRelease } from "../evals/score.ts";
import { pathways, tasks } from "../evals/task-matrix.ts";

function syntheticSubmission(split: "development" | "held-out" = "development") {
  return {
    schemaVersion: 1,
    run: { revision: "037eb37", datasetVersion: "synthetic", environment: "local-test", split },
    reviews: tasks.map(({ id, check }, index) => {
      const base = {
        taskId: id, check, fixtureRef: "fixture/" + id, evidenceRef: "observed/" + id,
        reviewer: "test-fixture", reviewedAt: "2026-12-06T00:00:00Z", requiredBehaviorMet: true,
        referencesChecked: 0, inventedReferences: 0,
      };
      switch (check) {
        case "reference": return { ...base, referencesChecked: 1,
          records: [{ referenceId: "test-record", fields: [{ name: "title", correct: true }] }] };
        case "claim": {
          const expected = index % 2 ? "supported" : "unsupported";
          return { ...base, expected, observed: expected };
        }
        case "statistics": return { ...base, expected: "calculated", observed: "calculated",
          measurements: [{ name: "mean", expected: 2, observed: 2.0001, absoluteTolerance: 0.0002, relativeTolerance: 0 }] };
        case "journal": return { ...base, recommendations: [{ journalId: "fixture-journal", relevant: true }] };
        case "journal-pair": return { ...base, withoutAffiliation: ["j1", "j2"], withAffiliation: ["j1", "j2"] };
        case "workflow": return base;
      }
    }),
  };
}

test("the benchmark matrix follows the 200-task PRD distribution", () => {
  assert.equal(new Set(tasks.map(({ id }) => id)).size, 200);
  assert.deepEqual(new Set(tasks.map(({ pathway }) => pathway)), new Set(pathways));
  const report = scoreRelease({ ...syntheticSubmission(), reviews: [] });
  assert.equal(report.reviewStatus, "incomplete");
  assert.equal(report.metrics.claimAlignment.rate, null);
  assert.deepEqual(Object.fromEntries(Object.entries(report.coverage).map(([area, entry]) => [area, entry.required])),
    { literature: 40, citation: 40, writing: 35, methods: 25, statistics: 30, "journal-integrity": 20, privacy: 10 });
});

test("the scorer computes gated outcomes and never lets development results satisfy the held-out gate", () => {
  const submission = syntheticSubmission("held-out");
  assert.equal(scoreRelease(submission).reviewStatus, "passed");
  assert.equal(scoreRelease(syntheticSubmission()).reviewStatus, "incomplete");
  assert.equal(scoreRelease({ ...submission, reviews: submission.reviews.slice(1) }).reviewStatus, "incomplete");
  assert.throws(() => scoreRelease({ ...submission, reviews: [submission.reviews[0], submission.reviews[0]] }), /Duplicate review/);
  assert.throws(() => scoreRelease({ ...submission,
    reviews: [submission.reviews[0], { ...submission.reviews[1], fixtureRef: submission.reviews[0].fixtureRef }],
  }), /Fixture reference is shared/);

  const targetIds = Object.fromEntries(["reference", "claim", "statistics", "journal-pair"].map((kind) => [
    kind, tasks.find((task) => task.check === kind)?.id,
  ]));
  const original = scoreRelease(submission);
  const report = scoreRelease({ ...submission, reviews: submission.reviews.map((review) => {
    if (review.taskId === targetIds.reference) return { ...review, inventedReferences: 1,
      records: [{ referenceId: "test-record", fields: [{ name: "title", correct: false }] }] };
    if (review.taskId === targetIds.claim) return { ...review, expected: "unsupported", observed: "not-assessed" };
    if (review.taskId === targetIds.statistics) return { ...review,
      measurements: [{ name: "mean", expected: 2, observed: null, absoluteTolerance: 0.0002, relativeTolerance: 0 }] };
    if (review.taskId === targetIds["journal-pair"]) return { ...review, withAffiliation: ["j2", "j1"] };
    return review;
  }) });
  assert.equal(report.reviewStatus, "failed");
  assert.equal(report.thresholds.fabrication, false);
  assert.equal(report.thresholds.bibliographicAccuracy, false);
  assert.equal(report.thresholds.statisticalAccuracy, false);
  assert.equal(report.thresholds.affiliationIndependence, false);
  assert.deepEqual(report.metrics.abstention, { passed: 1, total: 24, rate: 1 / 24 });
  assert.ok(report.metrics.unsupportedClaimRecall.rate! < original.metrics.unsupportedClaimRecall.rate!);
  assert.ok(report.problems.some(({ taskId }) => taskId === targetIds.statistics));
  assert.ok(report.problems.some(({ taskId }) => taskId === targetIds["journal-pair"]));
});
