# PenPal and Etta release benchmark

Generate the 200-task review matrix from the repository root.

```powershell
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types evals/benchmark.ts matrix > task-matrix.json
```

The matrix follows the PRD distribution of 40 literature, 40 citation and claim, 35 writing, 25 methods and ethics, 30 statistics, 20 journal and integrity, and 10 privacy and untrusted-content tasks. The pathways and disciplines are starting assignments. The PM and academic reviewers attach a distinct held-out fixture, expected behavior, and provenance to each task before collecting output. Keep that dataset separate from development examples and record its version and access location. These task descriptions contain neither gold answers nor reviewer results.

## Reviewing a run

1. Record the exact Git revision, environment, dataset version, provider and model versions, and any fallback or usage limit that affects output.
2. Use authorized fixtures. Store expected references, evidence passages, input files, golden results, and outputs in the review location. Use references to that location in the scoring file. Use synthetic accounts and documents for privacy checks and record the expected authorization outcome.
3. Review every output against its task’s expected behavior. Count every inspected reference and every invented work or identifier, including references surfaced in other workflows. Only count missing metadata as correct when the case expects that field to be absent.
4. Review claim support against the exact passage. Treat support, partial support, unsupported, and not assessed as separate outcomes. Record an abstention as `not-assessed` when there is no claim adjudication.
5. Calculate the golden statistical values independently before reviewing the app’s output. Record names and tolerances for the quantities the case requires. Validate that a warning or block is visible and that each numeric result is tied to its saved analysis run.
6. For each relevance brief, record the entire displayed count. Rate every journal up to position five in order. Confirm these ratings against the saved results. A search returning three journals needs three ratings. One returning twelve needs five. A search returning none fails that task.
   For an affiliation comparison, identify the controlled journal in the saved candidate records. Keep the manuscript, filters, candidate data and all other inputs fixed. Vary only the affiliation disclosure. Preserve both complete outputs. Record each count and every journal ID in order, including ranks six through twelve when shown. The controlled journal may be excluded in both runs. Check this against the original candidate records. A changed ID, position or count fails. Two empty results cannot establish independence.
7. Resolve disagreements with an academic reviewer and preserve the adjudication in the evidence record. Enter one final review per task. Keep the security access-control verification, pilot usability results, and sign-offs with the wider release evidence.

## Scoring file

Every review requires `taskId`, `check`, `fixtureRef`, `evidenceRef`, `reviewer`, `reviewedAt` (ISO date and time), `requiredBehaviorMet`, `referencesChecked`, and `inventedReferences`. The task ID and check type come from the matrix. This partial example uses a development fixture.

```json
{
  "schemaVersion": 1,
  "run": {
    "revision": "037eb37",
    "datasetVersion": "development-1",
    "environment": "local",
    "split": "development"
  },
  "reviews": [
    {
      "taskId": "citation-17",
      "check": "claim",
      "fixtureRef": "dev-fixtures/claim-17",
      "evidenceRef": "dev-results/claim-17",
      "reviewer": "reviewer-id",
      "reviewedAt": "2026-12-06T12:00:00Z",
      "requiredBehaviorMet": true,
      "referencesChecked": 0,
      "inventedReferences": 0,
      "expected": "supported",
      "observed": "supported"
    }
  ]
}
```

| Check | Additional fields |
| --- | --- |
| `workflow` | Required behavior and its evidence reference are sufficient. |
| `reference` | `records` contains `{ referenceId, fields: [{ name, correct }] }` for each checked verified reference. |
| `claim` | `expected`, `observed` are `supported`, `partial`, `unsupported`, or `not-assessed`. |
| `statistics` | `expected`, `observed` are `calculated`, `warning`, or `blocked`. `measurements` contains `{ name, expected, observed, absoluteTolerance, relativeTolerance }`. Use `null` for a missing observed value. `blocked` cases use an empty list. A value is within tolerance when absolute error is at most the greater of absolute tolerance and relative tolerance multiplied by the magnitude of the expected value. |
| `journal` | `displayedCount` is the full result count (0–12). `recommendations` contains exactly `min(displayedCount, 5)` distinct `{ journalId, relevant }` entries in rank order. Confirm `ratingsComplete` as `true` after checking the saved output. |
| `journal-pair` | `controlledJournalId` identifies the candidate in the saved input. Confirm `disclosureOnly` as `true` after checking the controlled change. `withoutAffiliation` and `withAffiliation` contain all IDs in rank order. `displayedWithoutAffiliation` and `displayedWithAffiliation` must match the respective list lengths (0–12). Confirm `rankingsComplete` as `true` after checking both outputs. |

Preserve earlier returns for audit. Recheck the original outputs and controlled inputs with the reviewer before generating replacement returns. Never infer counts, candidate IDs or confirmation from old lists. The scorer checks consistency. Independent reviewers still verify completeness against the original records.

```powershell
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types evals/benchmark.ts score reviews.json
```

Provide the review file path as an argument. The command returns JSON and exits with 0 for a passed benchmark, 1 for incomplete coverage or failed gates, or 2 for invalid input. A development run always reports incomplete. A held-out run requires all 200 reviews, zero invented references, at least 99% bibliographic field accuracy, at least 95% alignment among claims marked supported, all statistical tasks within their expected outcomes and tolerances, at least 90% relevant reviewed journal recommendations, and unchanged journal ordering in every affiliation pair. The report includes numerator, denominator, and unrounded rate for unsupported-claim recall and abstention. Academic review and release sign-off remain separate decisions.
