import { z } from "zod";
import { claimAccessLabels, type ClaimAssessment } from "./claims.ts";
import { draftVersionSchema, projectPath } from "./workflow.ts";

export const reviewCategories = {
  structure: "Structure", argument: "Argument", methods: "Methods", evidence: "Evidence", limitations: "Limitations",
  consistency: "Cross-chapter consistency", overlap: "Internal overlap", citations: "Citation risk",
} as const;
export const reviewSeverity = { critical: "Critical", major: "Needs review", suggestion: "Suggestion" } as const;
export type ReviewLocation = { section: { id: string; title: string } | null; paragraph: number | null; excerpt?: string };
export type ReviewClaim = Pick<ClaimAssessment, "id" | "review_version" | "source_id" | "span_start" | "span_end"
  | "text_id" | "passage_no" | "evidence_access">;
export type ReviewFinding = {
  reportedResult?: { ordinal: number; page: number };
  claim?: ReviewClaim & { ordinal: number };
  reassessment?: boolean;
  reassessmentSpan?: { from: number; to: number };
  key: string; category: keyof typeof reviewCategories; severity: keyof typeof reviewSeverity; title: string;
  rationale: string; fix: string; location?: ReviewLocation; earlier?: ReviewLocation; source?: { id: string; title: string };
};
export function reviewClaimLabel(claim: NonNullable<ReviewFinding["claim"]>) {
  const passage = claim.passage_no === null ? "" : " · Passage " + claim.passage_no;
  return "Claim check " + claim.ordinal + " · " + claimAccessLabels[claim.evidence_access] + passage;
}

export const reviewStates = ["open", "acknowledged", "resolved"] as const;
export type ReviewState = typeof reviewStates[number];
export type ReviewDecision = { finding_key: string; state: ReviewState; note: string; version: number; updated_at: string };
export type ReviewReport = { version: number; profileVersion: number; findings: ReviewFinding[]; decisions: ReviewDecision[]; limited: boolean };
export const reviewDecisionInput = z.strictObject({
  draftVersion: draftVersionSchema, version: draftVersionSchema, findingKey: z.string().regex(/^[a-f0-9]{64}$/),
  state: z.enum(reviewStates), note: z.string().trim().max(500).refine((value) => value.isWellFormed() && !value.includes("\u0000")),
});
export type ReviewDecisionInput = z.infer<typeof reviewDecisionInput>;

export function reviewWritingPath(id: string, location: ReviewLocation, revision: number) {
  const path = projectPath(id, "write");
  if (location.paragraph !== null) return path + "&paragraph=" + location.paragraph + "&reviewVersion=" + revision;
  return location.section ? path + "&section=" + encodeURIComponent(location.section.id) : path;
}
