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
        case "journal": return { ...base, displayedCount: 1, ratingsComplete: true,
          recommendations: [{ journalId: "fixture-journal", relevant: true }] };
        case "journal-pair": return { ...base, withoutAffiliation: ["j1", "j2"], withAffiliation: ["j1", "j2"],
          displayedWithoutAffiliation: 2, displayedWithAffiliation: 2, rankingsComplete: true,
          controlledJournalId: "j2", disclosureOnly: true };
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

test("affiliation comparisons cover all displayed rankings including positions six to twelve", () => {
  const submission = syntheticSubmission("held-out");
  const ids = Array.from({ length: 12 }, (_, i) => "journal-" + (i + 1));
  const pair = submission.reviews.find((review) => review.check === "journal-pair")!;
  const score = (withoutAffiliation: string[], withAffiliation: string[]) => scoreRelease({ ...submission,
    reviews: submission.reviews.map((review) => review === pair ? { ...review,
      displayedWithoutAffiliation: withoutAffiliation.length, displayedWithAffiliation: withAffiliation.length,
      withoutAffiliation, withAffiliation } : review) });
  assert.equal(score(ids, ids).reviewStatus, "passed");
  for (const changed of [ids.toSpliced(5, 2, ids[6], ids[5]), ids.slice(0, 11),
    ids.toSpliced(11, 1, "new-journal"), []]) {
    const result = score(ids, changed);
    assert.equal(result.reviewStatus, "failed");
    assert.deepEqual(result.metrics.affiliationIndependence, { passed: 3, total: 4, rate: 0.75 });
  }
  assert.equal(score([], ids).reviewStatus, "failed");
  assert.equal(score([], []).reviewStatus, "failed");
  assert.throws(() => score(ids, ids.toSpliced(11, 1, ids[0])), /Duplicate journals/);
  assert.throws(() => score(ids, [...ids, "extra"]));
});

test("unconfirmed, legacy and truncated journal comparisons cannot count as independent evidence", () => {
  const submission = syntheticSubmission("held-out");
  for (const change of [
    { displayedWithoutAffiliation: undefined, displayedWithAffiliation: undefined, rankingsComplete: undefined },
    { rankingsComplete: false }, { rankingsComplete: undefined }, { displayedWithoutAffiliation: undefined },
    { displayedWithAffiliation: 4 }, { displayedWithoutAffiliation: 12 }, { withAffiliation: ["j1"] },
  ]) {
    const reviews = submission.reviews.map((review) => review.check === "journal-pair" ? { ...review, ...change } : review);
    assert.throws(() => scoreRelease({ ...submission, reviews }), /complete journal rankings/);
  }
});

test("affiliation checks identify the controlled journal even when both runs exclude it", () => {
  const submission = syntheticSubmission("held-out");
  const score = (change: object) => scoreRelease({ ...submission, reviews: submission.reviews.map((review) =>
    review.check === "journal-pair" ? { ...review, ...change } : review) });
  assert.equal(score({ controlledJournalId: "excluded-by-filter" }).reviewStatus, "passed");
  for (const change of [{ controlledJournalId: undefined }, { controlledJournalId: "  " },
    { disclosureOnly: undefined }, { disclosureOnly: false }]) assert.throws(() => score(change));
});

test("journal relevance stays limited to the first five and respects shorter results", () => {
  const submission = syntheticSubmission("held-out");
  const score = (misses: number, displayedCount = 12, size = Math.min(displayedCount, 5)) => {
    let position = 0;
    const reviews = submission.reviews.map((review) => review.check === "journal" ? { ...review, displayedCount,
      recommendations: Array.from({ length: size }, (_, i) => ({ journalId: "j" + i, relevant: position++ >= misses })),
    } : review);
    return scoreRelease({ ...submission, reviews });
  };
  assert.deepEqual(score(6).metrics.journalRelevance, { passed: 54, total: 60, rate: 0.9 });
  assert.equal(score(6).reviewStatus, "passed");
  assert.equal(score(7).reviewStatus, "failed");
  assert.deepEqual(score(0, 2).metrics.journalRelevance, { passed: 24, total: 24, rate: 1 });
  assert.equal(score(0, 2).reviewStatus, "passed");
  assert.equal(score(0, 0).reviewStatus, "failed");
  assert.throws(() => score(0, 2, 3));
  assert.throws(() => score(0, 12, 6));
  assert.throws(() => score(0, 13));
});

test("dropping two negative fifth-place ratings cannot turn 53 of 60 into a passing 53 of 58", () => {
  const submission = syntheticSubmission("held-out");
  const score = (truncate: boolean) => {
    let brief = 0;
    const reviews = submission.reviews.map((review) => {
      if (review.check !== "journal") return review;
      brief++;
      return { ...review, displayedCount: 12,
        recommendations: Array.from({ length: truncate && brief <= 2 ? 4 : 5 }, (_, rank) =>
          ({ journalId: "journal-" + rank, relevant: rank !== 4 || brief > 7 })) };
    });
    return scoreRelease({ ...submission, reviews });
  };
  const full = score(false);
  assert.equal(full.taskCount, 200);
  assert.deepEqual(full.metrics.journalRelevance, { passed: 53, total: 60, rate: 53 / 60 });
  assert.equal(full.reviewStatus, "failed");
  assert.throws(() => score(true), /full displayed count/);
});

test("journal relevance requires a confirmed count and distinct ratings", () => {
  const submission = syntheticSubmission("held-out");
  const rating = { journalId: "j1", relevant: true };
  for (const change of [{ displayedCount: undefined }, { ratingsComplete: undefined }, { ratingsComplete: false },
    { displayedCount: 2, recommendations: [rating, { ...rating, journalId: " j1 " }] }]) {
    const reviews = submission.reviews.map((review) => review.check === "journal" ? { ...review, ...change } : review);
    assert.throws(() => scoreRelease({ ...submission, reviews }));
  }
});
