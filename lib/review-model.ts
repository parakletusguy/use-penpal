import { z } from "zod";
import { claimAccessLabels, type ClaimAssessment, type PendingReassessment } from "./claims.ts";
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

// Only dismiss the editor for the requested finding and the expected next version.
// The server trims the note before saving, including on an idempotent retry.
export function confirmedReviewDecision(value: unknown, input: ReviewDecisionInput): ReviewDecision | null {
  const receipt = z.object({
    status: z.literal("saved"),
    decision: z.object({
      finding_key: z.literal(input.findingKey), state: z.literal(input.state), note: z.literal(input.note.trim()),
      version: z.literal(input.version + 1), updated_at: z.string().min(1),
    }),
  }).safeParse(value);
  return receipt.success ? receipt.data.decision : null;
}

export function reviewDecisionLabel(finding: ReviewFinding, ordinal: number) {
  if (finding.claim) return "for claim check " + finding.claim.ordinal;
  const paragraph = finding.location?.paragraph;
  return "for finding " + ordinal + (paragraph ? " in paragraph " + paragraph : "") + " · " + finding.title;
}

export function reviewResultPath(id: string, version: number, page: number, ordinal?: number) {
  const url = projectPath(id, "review") + "&tab=results&resultPage=" + page + "&reviewVersion=" + version;
  return ordinal === undefined ? url : url + "&result=" + ordinal + "#reported-result-" + ordinal;
}

export type ResultRequest = { resultPage?: string; reviewVersion?: string; result?: string };

// Reported result numbers are positions in a particular saved manuscript.
// Never reuse a position after another tab saves or restores a revision.
export function reviewResultTarget(request: ResultRequest, version: number,
  current: { page: number; start: number; items: readonly unknown[] }) {
  const { resultPage, reviewVersion, result } = request;
  if (reviewVersion === undefined && result === undefined) return { stale: false };
  if (reviewVersion !== String(version) || resultPage !== String(current.page)) return { stale: true };
  if (result === undefined) return { stale: false };
  const index = current.items.findIndex((_, i) => String(current.start + i + 1) === result);
  return index === -1 ? { stale: true } : { stale: false, ordinal: current.start + index + 1 };
}

export function reviewWritingPath(id: string, location: ReviewLocation, revision: number) {
  const path = projectPath(id, "write");
  if (location.paragraph !== null) return path + "&paragraph=" + location.paragraph + "&reviewVersion=" + revision;
  return location.section ? path + "&section=" + encodeURIComponent(location.section.id) : path;
}

// A link is only a pointer into the authenticated, freshly loaded list. It never
// supplies claim text, evidence, a removal ID, or a selection for a model request.
function recheckLocation(version: number, paragraph: number, sourceId: string, from: number, to: number) {
  return [version, paragraph, sourceId, from, to].join(".");
}

export function reviewRecheckTarget(finding: ReviewFinding, version: number) {
  const { location, source, reassessmentSpan: span } = finding;
  if (!finding.reassessment || !location?.paragraph || !source || !span) return;
  return requestedRecheck(recheckLocation(version, location.paragraph, source.id, span.from, span.to));
}

export function reviewRecheckPath(id: string, finding: ReviewFinding, version: number) {
  const target = reviewRecheckTarget(finding, version);
  return target ? projectPath(id, "write") + "&recheck=" + target : undefined;
}

export function requestedRecheck(value: unknown) {
  return typeof value === "string" && /^\d{1,10}\.[1-9]\d{0,2}\.[a-f\d-]{36}\.\d{1,6}\.\d{1,6}$/i.test(value) ? value : undefined;
}

export function findRecheck(target: string, version: number | null, pending: PendingReassessment[]) {
  return pending.find(item => item.draft_version === version && target === recheckLocation(
    version, item.paragraph_no + 1, item.source_id, item.span_start, item.span_end));
}
