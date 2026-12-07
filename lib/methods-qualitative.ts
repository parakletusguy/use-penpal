import { z } from "zod";
import { methodText } from "./methods-planning.ts";

export const maxQualitativeCodes = 10;
export const maxCodeQuotes = 3;
export const maxProtocolSearches = 8;
export const codeStates = ["suggested", "kept", "dismissed"] as const;
export const codeStateLabels = { suggested: "Suggested", kept: "Kept in framework", dismissed: "Dismissed" } as const;
export const starterCodes = [
  { label: "Reported barrier", definition: "A condition described as making an activity or decision harder.",
    include: "The speaker explicitly describes an obstacle or delay.", exclude: "The speaker mentions a condition without relating it to a difficulty." },
  { label: "Reported enabler", definition: "Help or a condition described as making an activity or decision easier.",
    include: "The account connects a resource, person, or practice to an easier process.", exclude: "Support is mentioned without describing its role." },
  { label: "Context", definition: "Circumstances that help place an account in time, place, or social setting.",
    include: "A detail establishes where, when, or under what conditions something happened.", exclude: "The passage gives an interpretation or makes an outcome claim." },
] as const;

const quoteSchema = z.strictObject({
  source_id: z.uuid(), text_id: z.uuid(), passage_no: z.number().int().min(1).max(999_999),
  start: z.number().int().min(0).max(1800), end: z.number().int().min(1).max(1800),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(({ start, end }) => end > start);
export type QualitativeQuote = z.infer<typeof quoteSchema>;
export const quoteKey = ({ source_id, text_id, passage_no, start, end, digest }: QualitativeQuote) =>
  [source_id, text_id, passage_no, start, end, digest].join(":");
export type QualitativePreviews = Record<string, string>;

export function readQuoteSpan(body: string, start: number, end: number) {
  if (start < 0 || end <= start || end > body.length) return null;
  const span = body.slice(start, end);
  return span.trim() && span.isWellFormed() ? span : null;
}

const codeSchema = z.strictObject({
  id: z.uuid(), label: methodText(180), definition: methodText(700), include: methodText(700), exclude: methodText(700),
  theme: methodText(180), state: z.enum(codeStates),
  quotes: z.array(quoteSchema).max(maxCodeQuotes).refine((quotes) => new Set(quotes.map(quoteKey)).size === quotes.length),
});
export type QualitativeCode = z.infer<typeof codeSchema>;
const searchSchema = z.strictObject({
  id: z.uuid(), database: methodText(180), expression: methodText(1200), searchedOn: z.union([z.iso.date(), z.literal("")]),
});
export const methodsQualitativeSchema = z.strictObject({
  approach: methodText(1600), review: methodText(1600),
  codes: z.array(codeSchema).max(maxQualitativeCodes).refine((items) => new Set(items.map(({ id }) => id)).size === items.length),
  protocol: z.strictObject({
    scope: methodText(1200), include: methodText(1200), exclude: methodText(1200), screening: methodText(1200),
    searches: z.array(searchSchema).max(maxProtocolSearches).refine((items) => new Set(items.map(({ id }) => id)).size === items.length),
  }),
});
export type MethodsQualitative = z.infer<typeof methodsQualitativeSchema>;
export const blankMethodsQualitative: MethodsQualitative = { approach: "", review: "", codes: [],
  protocol: { scope: "", include: "", exclude: "", screening: "", searches: [] } };
