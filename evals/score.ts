import { z } from "zod";
import { tasks } from "./task-matrix.ts";

// Case specifications and reviews contain references to controlled evidence, not private manuscript text.
const evidenceRef = z.string().trim().min(1);
const reviewBase = z.object({
  taskId: evidenceRef,
  fixtureRef: evidenceRef,
  evidenceRef,
  reviewer: evidenceRef,
  reviewedAt: z.iso.datetime({ offset: true }),
  requiredBehaviorMet: z.boolean(),
  referencesChecked: z.number().int().nonnegative().max(10000),
  inventedReferences: z.number().int().nonnegative().max(10000),
});
const recommendation = z.object({ journalId: evidenceRef, relevant: z.boolean() }).strict();
const measurement = z.object({
  name: evidenceRef,
  expected: z.number().finite(),
  observed: z.number().finite().nullable(),
  absoluteTolerance: z.number().finite().nonnegative(),
  relativeTolerance: z.number().finite().nonnegative(),
}).strict();
const reviewSchema = z.discriminatedUnion("check", [
  reviewBase.extend({ check: z.literal("workflow") }).strict(),
  reviewBase.extend({ check: z.literal("reference"),
    records: z.array(z.object({
      referenceId: evidenceRef,
      fields: z.array(z.object({ name: evidenceRef, correct: z.boolean() }).strict()).min(1),
    }).strict()).min(1),
  }).strict(),
  reviewBase.extend({ check: z.literal("claim"),
    expected: z.enum(["supported", "partial", "unsupported", "not-assessed"]),
    observed: z.enum(["supported", "partial", "unsupported", "not-assessed"]),
  }).strict(),
  reviewBase.extend({ check: z.literal("statistics"),
    expected: z.enum(["calculated", "warning", "blocked"]), observed: z.enum(["calculated", "warning", "blocked"]),
    measurements: z.array(measurement),
  }).strict(),
  reviewBase.extend({ check: z.literal("journal"), recommendations: z.array(recommendation).max(5),
    displayedCount: z.number().int().min(0).max(12).optional(),
    ratingsComplete: z.boolean().optional(),
  }).strict(),
  reviewBase.extend({ check: z.literal("journal-pair"),
    withoutAffiliation: z.array(evidenceRef).max(12), withAffiliation: z.array(evidenceRef).max(12),
    // Parse older returns so the scorer can explain why a new comparison is required.
    displayedWithoutAffiliation: z.number().int().min(0).max(12).optional(),
    displayedWithAffiliation: z.number().int().min(0).max(12).optional(),
    rankingsComplete: z.boolean().optional(),
    controlledJournalId: evidenceRef.optional(),
    disclosureOnly: z.boolean().optional(),
  }).strict(),
]);

const submissionSchema = z.object({
  schemaVersion: z.literal(1),
  run: z.object({
    revision: z.string().regex(/^[a-f0-9]{7,64}$/i),
    datasetVersion: evidenceRef,
    environment: evidenceRef,
    split: z.enum(["development", "held-out"]),
  }).strict(),
  reviews: z.array(reviewSchema),
}).strict();

const count = (passed: number, total: number) => ({ passed, total, rate: total ? passed / total : null });
const unique = (values: string[]) => values.length === new Set(values).size;
const taskById = new Map(tasks.map((task) => [task.id, task]));
const withinTolerance = ({ expected, observed, absoluteTolerance, relativeTolerance }: z.infer<typeof measurement>) =>
  observed !== null && Math.abs(observed - expected) <= Math.max(absoluteTolerance, relativeTolerance * Math.abs(expected));

export function scoreRelease(input: unknown) {
  const submission = submissionSchema.parse(input);
  const seen = new Set<string>();
  const fixtures = new Set<string>();
  const problems: Array<{ taskId: string; reason: string }> = [];
  const coverage: Record<string, { reviewed: number; required: number }> = {};
  for (const task of tasks) {
    coverage[task.area] ??= { reviewed: 0, required: 0 };
    coverage[task.area].required++;
  }
  let referencesChecked = 0;
  let inventedReferences = 0;
  const fields = { correct: 0, total: 0, records: 0 };
  const claims = { total: 0, asserted: 0, aligned: 0, unsupported: 0, caught: 0, abstained: 0 };
  const stats = { tasks: 0, passed: 0, numeric: 0, numericPassed: 0 };
  const journals = { reviewed: 0, relevant: 0, pairs: 0, unchanged: 0 };

  for (const review of submission.reviews) {
    const task = taskById.get(review.taskId);
    if (!task || task.check !== review.check) throw new Error(`Unknown or mismatched review for ${review.taskId}.`);
    if (seen.has(review.taskId)) throw new Error(`Duplicate review for ${review.taskId}.`);
    if (fixtures.has(review.fixtureRef)) throw new Error(`Fixture reference is shared by multiple tasks for ${review.taskId}.`);
    if (review.inventedReferences > review.referencesChecked) throw new Error(`Invented reference count exceeds inspected references for ${review.taskId}.`);
    seen.add(review.taskId);
    fixtures.add(review.fixtureRef);
    coverage[task.area].reviewed++;
    referencesChecked += review.referencesChecked;
    inventedReferences += review.inventedReferences;
    if (!review.requiredBehaviorMet) problems.push({ taskId: review.taskId, reason: "Required behavior failed." });

    switch (review.check) {
      case "reference":
        if (review.referencesChecked < review.records.length || !unique(review.records.map(({ referenceId }) => referenceId))) {
          throw new Error(`Reference records are duplicated or were not individually checked for ${review.taskId}.`);
        }
        for (const record of review.records) {
          if (!unique(record.fields.map(({ name }) => name.toLowerCase()))) throw new Error(`Duplicate bibliographic fields for ${review.taskId}.`);
          fields.total += record.fields.length;
          fields.correct += record.fields.filter(({ correct }) => correct).length;
          fields.records++;
        }
        break;
      case "claim":
        claims.total++;
        if (review.observed === "supported") {
          claims.asserted++;
          if (review.expected === "supported") claims.aligned++;
        }
        if (review.expected === "unsupported") {
          claims.unsupported++;
          if (review.observed === "unsupported") claims.caught++;
        }
        if (review.observed === "not-assessed") claims.abstained++;
        break;
      case "statistics": {
        if (!unique(review.measurements.map(({ name }) => name))) throw new Error(`Duplicate statistics for ${review.taskId}.`);
        if (review.expected === "calculated" && review.measurements.length === 0) throw new Error(`Golden values missing for ${review.taskId}.`);
        if (review.expected === "blocked" && review.measurements.length > 0) throw new Error(`A blocked case cannot require numeric outputs for ${review.taskId}.`);
        const calculated = review.measurements.filter(withinTolerance).length;
        stats.tasks++;
        stats.numeric += review.measurements.length;
        stats.numericPassed += calculated;
        if (review.expected === review.observed && calculated === review.measurements.length) stats.passed++;
        else problems.push({ taskId: review.taskId, reason: "Expected statistical outcome or numerical tolerance failed." });
        break;
      }
      case "journal":
        if (review.ratingsComplete !== true || review.displayedCount === undefined ||
            review.recommendations.length !== Math.min(review.displayedCount, 5)) {
          throw new Error("Record the full displayed count and confirm every journal rating up to rank five.");
        }
        if (!unique(review.recommendations.map(({ journalId }) => journalId))) throw new Error(`Duplicate journal ratings for ${review.taskId}.`);
        if (review.recommendations.length === 0) problems.push({ taskId: review.taskId, reason: "No journal recommendations to review." });
        journals.reviewed += review.recommendations.length;
        journals.relevant += review.recommendations.filter(({ relevant }) => relevant).length;
        break;
      case "journal-pair":
        if (review.rankingsComplete !== true || review.displayedWithoutAffiliation !== review.withoutAffiliation.length ||
            review.displayedWithAffiliation !== review.withAffiliation.length) {
          throw new Error("Record both complete journal rankings, confirm the displayed counts and review all positions again.");
        }
        if (!review.controlledJournalId || review.disclosureOnly !== true) {
          throw new Error("Identify the controlled journal and confirm that only the affiliation disclosure changed.");
        }
        if (!unique(review.withoutAffiliation) || !unique(review.withAffiliation)) throw new Error(`Duplicate journals in ranking comparison for ${review.taskId}.`);
        journals.pairs++;
        if (!review.withoutAffiliation.length && !review.withAffiliation.length) {
          problems.push({ taskId: review.taskId, reason: "Two empty results cannot establish ranking independence." });
        } else if (review.withoutAffiliation.length === review.withAffiliation.length &&
            review.withoutAffiliation.every((id, index) => id === review.withAffiliation[index])) journals.unchanged++;
        else problems.push({ taskId: review.taskId, reason: "Affiliation changed journal selection or order." });
        break;
    }
  }

  const missing = tasks.filter(({ id }) => !seen.has(id)).map(({ id }) => id);
  const metrics = {
    fabrication: { referencesChecked, inventedReferences },
    bibliographicAccuracy: { ...count(fields.correct, fields.total), records: fields.records },
    claimAlignment: count(claims.aligned, claims.asserted),
    unsupportedClaimRecall: count(claims.caught, claims.unsupported),
    abstention: count(claims.abstained, claims.total),
    statisticalAccuracy: count(stats.passed, stats.tasks),
    numericalTolerance: count(stats.numericPassed, stats.numeric),
    journalRelevance: count(journals.relevant, journals.reviewed),
    affiliationIndependence: count(journals.unchanged, journals.pairs),
  };
  const thresholds = {
    fabrication: referencesChecked > 0 && inventedReferences === 0,
    bibliographicAccuracy: fields.total > 0 && fields.correct * 100 >= fields.total * 99,
    claimAlignment: claims.asserted > 0 && claims.aligned * 100 >= claims.asserted * 95,
    unsupportedClaimRecallMeasured: claims.unsupported > 0,
    statisticalAccuracy: stats.tasks > 0 && stats.numeric > 0 && stats.passed === stats.tasks,
    journalRelevance: journals.reviewed > 0 && journals.relevant * 100 >= journals.reviewed * 90,
    affiliationIndependence: journals.pairs > 0 && journals.unchanged === journals.pairs,
  };
  const reviewStatus = missing.length || submission.run.split !== "held-out" ? "incomplete"
    : problems.length || Object.values(thresholds).some((passed) => !passed) ? "failed" : "passed";
  return { run: submission.run, reviewStatus, taskCount: seen.size, expectedTasks: tasks.length, coverage,
    metrics, thresholds, problems, missing };
}
