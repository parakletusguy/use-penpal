import { z } from "zod";
import { draftSchema, draftVersionSchema, projectIdSchema, type Draft } from "./workflow.ts";

export const writingConsent = "selected-writing-v2";
export const writingSuggestionVersion = "selected-writing-v2";
export const writingModes = ["clarity", "tone", "paraphrase"] as const;
export const writingModeLabels = { clarity: "Improve clarity", tone: "Academic tone", paraphrase: "Paraphrase" } as const;

const selectionSpan = z.strictObject({
  paragraph: z.number().int().min(0).max(299),
  from: z.number().int().nonnegative().max(200_000),
  to: z.number().int().positive().max(200_000),
}).refine(({ from, to }) => to > from);
const writtenText = (limit: number) => z.string().trim().min(1).max(limit)
  .refine((value) => value.isWellFormed() && !/[\p{Cc}\u2028\u2029\uFFFC]/u.test(value));
export const suggestedText = writtenText(1200);
const previewInput = z.strictObject({
  action: z.literal("preview"), version: draftVersionSchema, span: selectionSpan, includeContext: z.boolean(),
  mode: z.enum(writingModes), abstractSourceId: projectIdSchema.nullable(),
});
const generateInput = previewInput.extend({
  action: z.literal("generate"), id: z.uuid(), consent: z.literal(writingConsent),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type PreviewWritingInput = z.infer<typeof previewInput>;
export const writingRequest = z.discriminatedUnion("action", [
  previewInput, generateInput,
  z.strictObject({ action: z.literal("apply"), id: z.uuid(), replacement: suggestedText.nullable() }),
  z.strictObject({ action: z.literal("reject"), id: z.uuid() }),
]);
export type WritingSpan = z.infer<typeof selectionSpan>;
export type GenerateWritingInput = z.infer<typeof generateInput>;
export type WritingMode = typeof writingModes[number];
type Paragraph = Extract<Draft["content"][number], { type: "paragraph" }>;
type Inline = NonNullable<Paragraph["content"]>[number];
type TextNode = Extract<Inline, { type: "text" }>;

export type WritingSourceLink = { id: string; title: string };
export type WritingAbstract = { sourceId: string; quote: string };
export type WritingSuggestion = {
  id: string; draft_version: number; profile_version: number; span: WritingSpan; mode: WritingMode;
  original: string; proposal: string; explanation: string; section: string;
  sources: WritingSourceLink[]; abstract_source_id: string | null; evidence: WritingAbstract | null;
  status: "staged" | "applied" | "rejected"; applied_version: number | null; applied_text: string | null;
};

function scopeOf(document: Draft, span: WritingSpan) {
  let paragraph = 0;
  let sectionId: string | null = null;
  let section = "Manuscript";
  for (const [index, block] of document.content.entries()) {
    if (block.type === "sectionHeading") {
      section = block.attrs.title;
      sectionId = block.attrs.id;
    } else if (block.type === "paragraph" && paragraph++ === span.paragraph) return { index, sectionId, section, nodes: block.content ?? [] };
  }
  return null;
}

const sizeOf = (node: Inline) => node.type === "text" ? node.text.length : 1;
const markKey = (node: TextNode) => (node.marks ?? []).map(({ type }) => type).sort().join(",");

function joinTextRuns(nodes: Inline[]) {
  const joined: Inline[] = [];
  for (const node of nodes) {
    const previous = joined.at(-1);
    if (node.type === "text" && previous?.type === "text" && markKey(node) === markKey(previous)
      && previous.text.length + node.text.length <= 25_000) {
      joined[joined.length - 1] = { ...previous, text: previous.text + node.text };
    } else joined.push(node);
  }
  return joined;
}

export function readWritingSelection(document: Draft, span: WritingSpan) {
  const scope = scopeOf(document, span);
  if (!scope || span.to <= span.from || span.from < 0) return null;
  let offset = 0;
  let original = "";
  let first: TextNode | undefined;
  for (const node of scope.nodes) {
    const start = offset;
    offset += sizeOf(node);
    if (offset <= span.from || start >= span.to) continue;
    if (node.type !== "text" || (first && markKey(first) !== markKey(node))) return null;
    first ??= node;
    original += node.text.slice(Math.max(0, span.from - start), Math.min(node.text.length, span.to - start));
  }
  if (!first || span.to > offset || !writtenText(900).safeParse(original).success || original.trim().length < 8
    || original.length > 900 || !original.isWellFormed()) return null;
  return {
    ...scope, original, marks: first.marks,
    sourceIds: [...new Set(scope.nodes.flatMap((node) => node.type === "citation" ? [node.attrs.sourceId] : []))],
  };
}

export function applyWritingText(document: Draft, span: WritingSpan, original: string, replacement: string): Draft | null {
  const selected = readWritingSelection(document, span);
  const valid = suggestedText.safeParse(replacement);
  if (!selected || selected.original !== original || !valid.success || valid.data === original.trim()) return null;

  const text = (original.match(/^\s*/)?.[0] ?? "") + valid.data + (original.match(/\s*$/)?.[0] ?? "");
  const before: Inline[] = [];
  const after: Inline[] = [];
  let offset = 0;
  for (const node of selected.nodes) {
    const start = offset;
    offset += sizeOf(node);
    if (offset <= span.from) before.push(node);
    else if (start >= span.to) after.push(node);
    else if (node.type === "text") {
      if (start < span.from) before.push({ ...node, text: node.text.slice(0, span.from - start) });
      if (offset > span.to) after.push({ ...node, text: node.text.slice(span.to - start) });
    }
  }
  const inserted: TextNode = selected.marks ? { type: "text", text, marks: selected.marks } : { type: "text", text };
  const content = [...document.content];
  const paragraph = content[selected.index];
  if (paragraph.type !== "paragraph") return null;
  content[selected.index] = { ...paragraph, content: joinTextRuns([...before, inserted, ...after]) };
  const updated = draftSchema.safeParse({ ...document, content });
  return updated.success ? updated.data : null;
}

const numbers = (text: string): string[] => text.match(/\p{N}+(?:[.,]\p{N}+)*/gu) ?? [];
const addresses = (text: string): string[] => text.match(/https?:\/\/\S+|\b10\.\d{4,9}\/\S+/gi) ?? [];
export const writingModelOutput = z.strictObject({
  replacement: suggestedText.nullable(), explanation: writtenText(350), evidenceQuote: writtenText(300).nullable(),
});

export function validateWritingOutput(input: unknown, original: string, abstract?: string) {
  const result = writingModelOutput.parse(input);
  if (result.evidenceQuote && !abstract?.includes(result.evidenceQuote)) throw new Error("Unsupported evidence quotation.");
  if (result.replacement === null || result.replacement === original.trim()) return null;
  if (JSON.stringify(numbers(result.replacement)) !== JSON.stringify(numbers(original))
    || addresses(result.replacement).some((address) => !addresses(original).includes(address))) {
    throw new Error("Replacement introduced an unsupported numeric or bibliographic detail.");
  }
  return { ...result, replacement: result.replacement };
}
