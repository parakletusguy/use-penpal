import { z } from "zod";
import { draftParagraphs, evidenceQuery, type Draft } from "./workflow.ts";

export const claimConsent = "claim-evidence-v1";
export const metadataOnlyConsent = "claim-metadata-only-v1";
export const claimAssessmentVersion = "claim-support-v1";
export const claimStatuses = ["supported", "partial", "unsupported", "not-assessed"] as const;
export type ClaimStatus = (typeof claimStatuses)[number];
export const claimLabels: Record<ClaimStatus, string> = {
  supported: "Supported", partial: "Partially supported", unsupported: "Unsupported", "not-assessed": "Not assessed",
};
export const claimAccessLabels = {
  "metadata-only": "Metadata only", abstract: "Abstract only", excerpt: "Excerpt supplied", "full-text": "Full text supplied",
} as const;

const nonnegative = z.number().int().min(0).max(2_000_000_000);
const offset = z.number().int().min(0).max(200_000);
const span = z.strictObject({ paragraph: z.number().int().min(0).max(299), from: offset, to: offset });
export type ClaimSpan = z.infer<typeof span>;
const assess = z.strictObject({
  action: z.literal("assess"), id: z.uuid(), sourceId: z.uuid(), draftVersion: nonnegative,
  span, consent: z.enum([claimConsent, metadataOnlyConsent]),
  passage: z.strictObject({ text_id: z.uuid(), passage_no: z.number().int().min(1).max(999_999) }).nullable(),
});
const review = z.strictObject({
  action: z.literal("review"), id: z.uuid(), version: nonnegative, status: z.enum(claimStatuses),
  note: z.string().trim().min(1).max(500).refine((value) => value.isWellFormed() && !value.includes("\u0000")),
});
export const claimRequest = z.discriminatedUnion("action", [
  assess, review, z.strictObject({ action: z.literal("find-passage"), sourceId: z.uuid(), query: evidenceQuery }),
]).refine((input) => input.action !== "assess" ||
  (input.span.to > input.span.from && (input.consent !== metadataOnlyConsent || input.passage === null)));
export type ClaimAssessmentInput = z.infer<typeof assess>;
export type ClaimReviewInput = z.infer<typeof review>;
export type ClaimAssessment = {
  id: string; source_id: string; draft_version: number; paragraph_no: number; span_start: number; span_end: number;
  claim: string; text_id: string | null; passage_no: number | null; evidence_access: keyof typeof claimAccessLabels;
  status: ClaimStatus; rationale: string; excerpt: string | null; model: string | null; assessment_version: string;
  reviewer_status: ClaimStatus | null; reviewer_note: string | null; review_version: number; created_at: string;
};

export function readClaimSpan(draft: Draft, location: ClaimSpan) {
  const nodes = draftParagraphs(draft)[location.paragraph]?.content;
  if (!nodes) return null;
  const paragraph = nodes.map((node) => node.type === "text" ? node.text : node.type === "hardBreak" ? "\n" : "\uFFFC").join("");
  if (location.from >= location.to || location.to > paragraph.length) return null;
  const text = paragraph.slice(location.from, location.to).trim();
  if (Array.from(text).length < 8 || text.length > 600 || !text.isWellFormed() || /[\u0000\uFFFC]/.test(text)) return null;
  const sources = [...new Set(nodes.flatMap((node) => node.type === "citation" ? [node.attrs.sourceId] : []))];
  return { text, sources };
}
