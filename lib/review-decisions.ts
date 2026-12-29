import { readRecordPages } from "./record-pages.ts";
import type { ReviewDecision } from "./review-model.ts";

type DecisionPage = (keys: string[], from: number, to: number) =>
  PromiseLike<{ data: ReviewDecision[] | null; count: number | null; error: unknown }>;

export async function readReviewDecisions(keys: string[], page: DecisionPage) {
  // Finding keys are 64 characters each. Keep the filter short even for long manuscripts.
  const unique = [...new Set(keys)];
  const batches: string[][] = [];
  for (let start = 0; start < unique.length; start += 36) batches.push(unique.slice(start, start + 36));
  const rows = await Promise.all(batches.map(batch => readRecordPages<ReviewDecision>(
    batch, row => row.finding_key, (filter, from, to) => page(filter ?? batch, from, to))));
  return rows.flat();
}
