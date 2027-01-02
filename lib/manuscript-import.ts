import { z } from "zod";
import { manuscriptTableAttrs, type ManuscriptTableAttrs } from "./manuscript-table.ts";
import { draftSchema, draftVersionSchema, type Draft, type DraftSection } from "./workflow.ts";

export const manuscriptMaxBytes = 3 * 1024 * 1024;
export const manuscriptMaxSections = 60;
export const manuscriptMaxParagraphs = 280;
export const manuscriptMaxCharacters = 120_000;
export const manuscriptFormats = ["docx", "pdf", "txt"] as const;
export type ManuscriptFormat = typeof manuscriptFormats[number];
export const guidePurposes = ["programme-guide", "journal-instructions"] as const;
export type GuidePurpose = typeof guidePurposes[number];
export const ethicsFilePurpose = "ethics-support";
export const filePurposes = ["manuscript", ...guidePurposes, ethicsFilePurpose] as const;
export type FilePurpose = typeof filePurposes[number];
export const archiveKinds = ["manuscript", "guidance", "ethics"] as const;
export type ArchiveKind = typeof archiveKinds[number];
export const purposeLabels: Record<GuidePurpose, string> = {
  "programme-guide": "Programme guide", "journal-instructions": "Journal instructions",
};
export type ImportState = "ready" | "partial" | "needs-text" | "failed" | "archived";
export type ImportedSection = {
  heading: string; paragraphs: string[];
  lists?: { index: number; kind: "bullet" | "number" }[];
  footnotes?: { index: number; offset: number; note: string }[];
  tables?: { afterParagraphs: number; table: ManuscriptTableAttrs }[];
};
export type ImportExtraction = { state: Exclude<ImportState, "archived">; sections: ImportedSection[]; notices: string[] };
export type ManuscriptImportSummary = {
  id: string; file_name: string; format: ManuscriptFormat; size_bytes: number; purpose: FilePurpose;
  state: ImportState; notices: string[]; created_at: string;
};
export type ManuscriptImport = ManuscriptImportSummary & { sections: ImportedSection[] };
export type GuideSource = Pick<ManuscriptImportSummary, "id" | "file_name"> & { purpose: GuidePurpose };

export function isGuideSource(source: ManuscriptImportSummary): source is ManuscriptImportSummary & GuideSource {
  return source.purpose === "programme-guide" || source.purpose === "journal-instructions";
}

export const importMapping = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("skip") }),
  z.strictObject({ kind: z.literal("section"), id: z.string().min(1).max(72) }),
  z.strictObject({ kind: z.literal("new"), title: z.string().trim().min(1).max(120) }),
]);
export type ImportTarget = z.infer<typeof importMapping>;
export const applyImportInput = z.strictObject({
  version: draftVersionSchema, operationId: z.uuid(),
  mapping: z.array(importMapping).min(1).max(manuscriptMaxSections),
});

export function guessImportMapping(heading: string, outline: DraftSection["attrs"][]): ImportTarget {
  const normalize = (value: string) => value.toLowerCase().replace(/^chapter\s+(?:\d+|[ivxlcdm]+)[.:\s–-]+/i, "")
    .replace(/^\d+(?:\.\d+)*[.:\s–-]+/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const matched = outline.find(({ title }) => normalize(title) === normalize(heading));
  return matched ? { kind: "section", id: matched.id } : { kind: "skip" };
}

export function importedInlineContent(text: string, notes: { offset: number; note: string }[] = []) {
  const content: NonNullable<Extract<Draft["content"][number], { type: "paragraph" }>["content"]> = [];
  function append(part: string) {
    for (const [index, line] of part.split("\n").entries()) {
      if (index) content.push({ type: "hardBreak" });
      if (line) content.push({ type: "text", text: line });
    }
  }
  let start = 0;
  for (const { offset, note } of notes) {
    append(text.slice(start, offset));
    content.push({ type: "footnote", attrs: { note } });
    start = offset;
  }
  append(text.slice(start));
  return content;
}

function toParagraph(text: string, listKind?: "bullet" | "number", notes?: ImportedSection["footnotes"]): Draft["content"][number] {
  const content = importedInlineContent(text, notes);
  return { type: "paragraph", ...(listKind && { attrs: { listKind } }), content };
}

export function importedBlocks(section: ImportedSection): Draft["content"] {
  const after = new Map<number, Draft["content"]>();
  for (const entry of section.tables ?? []) {
    const parsed = manuscriptTableAttrs.safeParse(entry.table);
    if (!parsed.success) continue;
    const index = Math.max(0, Math.min(section.paragraphs.length, entry.afterParagraphs));
    const list = after.get(index) ?? [];
    list.push({ type: "manuscriptTable", attrs: parsed.data });
    after.set(index, list);
  }
  const kinds = new Map(section.lists?.map(({ index, kind }) => [index, kind]));
  const notes = new Map<number, NonNullable<ImportedSection["footnotes"]>>();
  for (const entry of section.footnotes ?? []) {
    const list = notes.get(entry.index) ?? [];
    list.push(entry);
    notes.set(entry.index, list);
  }
  return [...(after.get(0) ?? []), ...section.paragraphs.flatMap((text, index) => [
    toParagraph(text, kinds.get(index), notes.get(index)), ...(after.get(index + 1) ?? []),
  ])];
}

export function appendImportedSections(
  document: Draft, sections: ImportedSection[], mapping: ImportTarget[], operationId: string,
) {
  if (sections.length !== mapping.length || mapping.every(({ kind }) => kind === "skip")) return null;
  const destinations = new Map<string, Draft["content"]>();
  const newSections: Draft["content"] = [];
  const ids = new Set(document.content.flatMap((block) => block.type === "sectionHeading" ? [block.attrs.id] : []));

  for (const [index, target] of mapping.entries()) {
    if (target.kind === "skip") continue;
    const blocks = importedBlocks(sections[index]);
    if (target.kind === "new") {
      newSections.push({ type: "sectionHeading", attrs: { id: "import-" + operationId + "-" + index, title: target.title, level: 1 } },
        ...blocks);
    } else {
      if (!ids.has(target.id)) return null;
      const existing = destinations.get(target.id) ?? [];
      destinations.set(target.id, [...existing, ...blocks]);
    }
  }
  const content: Draft["content"] = [];
  let destination: string | undefined;
  for (const block of document.content) {
    if (block.type === "sectionHeading") {
      if (destination) content.push(...(destinations.get(destination) ?? []));
      destination = block.attrs.id;
    }
    content.push(block);
  }
  if (destination) content.push(...(destinations.get(destination) ?? []));
  content.push(...newSections);
  const parsed = draftSchema.safeParse({ type: "doc", content });
  if (!parsed.success || JSON.stringify(parsed.data).length > 195_000) return null;
  return parsed.data;
}
