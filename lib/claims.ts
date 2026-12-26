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

// Tiptap counts UTF-16 code units. Each citation and line break occupies one position.
function claimParagraph(nodes: NonNullable<ReturnType<typeof draftParagraphs>[number]["content"]>) {
  const text = nodes.map((node) => node.type === "text" ? node.text : node.type === "hardBreak" ? "\n" : "\uFFFC").join("");
  const sources = new Set(nodes.flatMap((node) => node.type === "citation" ? [node.attrs.sourceId] : []));
  return { text, sources };
}

export function indexClaimParagraphs(draft: Draft) {
  return draftParagraphs(draft).map(({ content }) => claimParagraph(content ?? []));
}

// A saved check belongs only to the selected occurrence in its original revision.
// In another revision surface wording matches for inspection, never as fresh support.
export function locateClaim(paragraphs: ReturnType<typeof indexClaimParagraphs>,
  check: Pick<ClaimAssessment, "claim" | "paragraph_no" | "span_start" | "span_end" | "source_id" | "draft_version">,
  savedVersion: number | null, occurrence = 0) {
  const { claim, source_id, span_start, span_end, paragraph_no } = check;
  if (!claim || claim.includes("\uFFFC")) return null;
  if (check.draft_version === savedVersion) {
    const original = paragraphs[paragraph_no];
    if (!original || span_start < 0 || span_end > original.text.length) return null;
    const selected = original.text.slice(span_start, span_end);
    if (selected.trim() !== claim) return null;
    const from = span_start + selected.indexOf(claim);
    return { span: { paragraph: paragraph_no, from, to: from + claim.length }, count: 1, cited: original.sources.has(source_id) };
  }

  // Retain one location even when the same words appear many times.
  let span: ClaimSpan | undefined;
  let count = 0;
  for (const [paragraph, { text }] of paragraphs.entries()) {
    for (let from = text.indexOf(claim); from >= 0; from = text.indexOf(claim, from + 1)) {
      if (count === occurrence) span = { paragraph, from, to: from + claim.length };
      count++;
    }
  }
  return span ? { span, count, cited: paragraphs[span.paragraph].sources.has(source_id) } : null;
}

export function readClaimSpan(draft: Draft, location: ClaimSpan) {
  const nodes = draftParagraphs(draft)[location.paragraph]?.content;
  if (!nodes) return null;
  const { text: paragraph, sources } = claimParagraph(nodes);
  if (location.from >= location.to || location.to > paragraph.length) return null;
  const text = paragraph.slice(location.from, location.to).trim();
  if (Array.from(text).length < 8 || text.length > 600 || !text.isWellFormed() || /[\u0000\uFFFC]/.test(text)) return null;
  return { text, sources: [...sources] };
}
