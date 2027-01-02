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
  assess, assess.extend({ action: z.literal("lookup") }), review, z.strictObject({ action: z.literal("find-passage"), sourceId: z.uuid(), query: evidenceQuery }),
]).refine((input) => (input.action !== "assess" && input.action !== "lookup") ||
  (input.span.to > input.span.from && (input.consent !== metadataOnlyConsent || input.passage === null)));
export type ClaimAssessmentInput = z.infer<typeof assess>;
export type ClaimReviewInput = z.infer<typeof review>;
export type ClaimAssessment = {
  id: string; source_id: string; draft_version: number; paragraph_no: number; span_start: number; span_end: number;
  claim: string; text_id: string | null; passage_no: number | null; evidence_access: keyof typeof claimAccessLabels;
  status: ClaimStatus; rationale: string; excerpt: string | null; model: string | null; assessment_version: string;
  reviewer_status: ClaimStatus | null; reviewer_note: string | null; review_version: number; created_at: string;
  reassesses?: string[];
};

// Confirmation and recovery must describe the same saved selection. Never
// show a response for different wording or evidence just because its ID matches.
export function matchesClaimResponse(record: ClaimAssessment | null | undefined,
  input: Omit<ClaimAssessmentInput, "action">, text: string): record is ClaimAssessment {
  if (!record || record.id !== input.id || record.source_id !== input.sourceId ||
    record.draft_version !== input.draftVersion || record.claim !== text ||
    record.paragraph_no !== input.span.paragraph || record.span_start !== input.span.from ||
    record.span_end !== input.span.to || record.text_id !== (input.passage?.text_id ?? null) ||
    record.passage_no !== (input.passage?.passage_no ?? null)) return false;

  if (input.consent === metadataOnlyConsent) {
    return !input.passage && record.evidence_access === "metadata-only" &&
      record.status === "not-assessed" && record.model === null;
  }
  if (typeof record.model !== "string" || !record.model.trim() ||
    !claimStatuses.includes(record.status) || record.status === "not-assessed") return false;
  return input.passage
    ? record.evidence_access === "excerpt" || record.evidence_access === "full-text"
    : record.evidence_access === "abstract";
}

// A review only changes these three fields. Keep the original evidence even if
// an interrupted response is recovered from the saved checks panel.
export function confirmClaimReview(previous: ClaimAssessment, status: ClaimStatus, note: string, response: unknown) {
  if (!response || typeof response !== "object") return null;
  const saved = response as Partial<ClaimAssessment>;
  if (saved.id !== previous.id || saved.source_id !== previous.source_id ||
      saved.draft_version !== previous.draft_version || saved.review_version !== previous.review_version + 1 ||
      saved.reviewer_status !== status || saved.reviewer_note !== note.trim()) return null;
  return { ...previous, review_version: saved.review_version, reviewer_status: status, reviewer_note: saved.reviewer_note };
}

export type PendingReassessment = Pick<ClaimAssessment, "id" | "draft_version" | "paragraph_no" | "span_start"
  | "span_end" | "claim" | "source_id"> & { requires_reviewer: boolean };

// Earlier review only needs the claim, its source and the human decision.
export type PriorClaim = Pick<ClaimAssessment, "id" | "source_id" | "draft_version" | "claim" | "text_id"
  | "passage_no" | "evidence_access" | "reviewer_status" | "review_version">;

// Tiptap counts UTF-16 code units. Keep every inline marker at one position.
export function claimParagraph(nodes: NonNullable<ReturnType<typeof draftParagraphs>[number]["content"]>) {
  let text = "";
  const sources = new Set<string>();
  const footnoteOffsets: number[] = [];
  for (const node of nodes) {
    if (node.type === "footnote") footnoteOffsets.push(text.length);
    if (node.type === "citation") sources.add(node.attrs.sourceId);
    text += node.type === "text" ? node.text : node.type === "hardBreak" ? "\n" : "\uFFFC";
  }
  return { text, sources, footnoteOffsets };
}

// Expand labels for display only, after selecting the excerpt. Keep note text private.
export function markFootnotes(text: string, offsets: readonly number[] = [], start = 0) {
  if (!offsets.length) return text;
  const notes = new Set(offsets);
  return text.replace(/\uFFFC/g, (marker, index: number) => notes.has(start + index) ? "[footnote]" : marker);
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

// Reflow can replace a normal space with a hard break or a run of spaces.
// Keep a mapping back to the original UTF-16 offsets used by the editor.
function compactSpacing(text: string) {
  if (!/\s{2}|[^\S ]/u.test(text)) return { text, offsets: null };
  const offsets: number[] = [];
  // Step through code units so a surrogate pair still occupies two positions.
  let compact = "";
  for (let i = 0; i < text.length; i++) {
    offsets.push(i);
    if (/\s/.test(text[i])) {
      compact += " ";
      while (i + 1 < text.length && /\s/.test(text[i + 1])) i++;
    } else compact += text[i];
  }
  offsets.push(text.length);
  return { text: compact, offsets };
}

type SelectionContext = { paragraph: string; from: number; to: number };

// Only allow a partial word when the original selection cut that same word.
// For example, "attendanc" selected inside "attendance" must not silently
// disappear when the researcher saves an unrelated edit in another section.
function wordFragments(words: Intl.Segmenter, context: SelectionContext) {
  const { paragraph, from, to } = context;
  const segments = words.segment(paragraph);
  const first = segments.containing(from);
  const last = segments.containing(to - 1);
  return { left: first ? paragraph.slice(first.index, from) : "",
    right: last ? paragraph.slice(to, last.index + last.segment.length) : "" };
}

// Review only. Unlike editor navigation, an earlier warning must match whole
// words in a paragraph citing the same source. Segment each matching paragraph
// once so scripts without spaces and UTF-16 offsets both work.
export function citedClaimLocator(draft: Draft) {
  const paragraphs = indexClaimParagraphs(draft);
  const words = new Intl.Segmenter("und", { granularity: "word" });
  const boundaries = new Map<number, Set<number>>();
  const compacted = new Map<number, ReturnType<typeof compactSpacing>>();
  return ({ claim, source_id }: Pick<ClaimAssessment, "claim" | "source_id">,
    onMatch?: (span: ClaimSpan) => void, original?: SelectionContext) => {
    if (!claim || claim.includes("\uFFFC")) return null;
    let span: ClaimSpan | undefined;
    let count = 0;
    const needle = original ? claim.replace(/\s+/g, " ") : claim;
    const { left, right } = original ? wordFragments(words, original) : { left: "", right: "" };
    for (const [paragraph, { text, sources }] of paragraphs.entries()) {
      if (!sources.has(source_id)) continue;
      if (original && !compacted.has(paragraph)) compacted.set(paragraph, compactSpacing(text));
      const mapped = original ? compacted.get(paragraph) : undefined;
      const search = mapped?.text ?? text;
      const first = search.indexOf(needle);
      if (first === -1) continue;
      let edges = boundaries.get(paragraph);
      if (!edges) {
        edges = new Set([text.length]);
        for (const { index } of words.segment(text)) edges.add(index);
        boundaries.set(paragraph, edges);
      }
      for (let index = first; index >= 0; index = search.indexOf(needle, index + 1)) {
        const from = mapped?.offsets?.[index] ?? index;
        const to = mapped?.offsets?.[index + needle.length] ?? index + needle.length;
        if (!edges.has(from) && !(left && edges.has(from - left.length) && text.endsWith(left, from))) continue;
        if (!edges.has(to) && !(right && edges.has(to + right.length) && text.startsWith(right, to))) continue;
        span ??= { paragraph, from, to };
        onMatch?.({ paragraph, from, to });
        count++;
      }
    }
    return span ? { span, count } : null;
  };
}

export function validClaimText(text: string) {
  return text.length <= 600 && Array.from(text).length >= 8 && text.isWellFormed() && !/[\u0000\uFFFC]/.test(text);
}

export function readClaimSelection(draft: Draft, location: ClaimSpan) {
  const nodes = draftParagraphs(draft)[location.paragraph]?.content;
  if (!nodes) return null;
  const { text: paragraph, sources } = claimParagraph(nodes);
  if (location.from >= location.to || location.to > paragraph.length) return null;
  const text = paragraph.slice(location.from, location.to).trim();
  if (!validClaimText(text)) return null;
  const from = paragraph.indexOf(text, location.from);
  return { text, sources: [...sources], context: { paragraph, from, to: from + text.length } };
}

export function readClaimSpan(draft: Draft, location: ClaimSpan) {
  const selection = readClaimSelection(draft, location);
  return selection && { text: selection.text, sources: selection.sources };
}
