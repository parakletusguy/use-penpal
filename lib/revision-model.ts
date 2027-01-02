import { z } from "zod";
import { citationLabels, type CitationOption } from "./citation-labels.ts";
import { tablePlainText } from "./manuscript-table.ts";
import { citationStyleSchema, citedSourceIds, draftSchema, footnotePlainText, draftVersionSchema, type CitationStyle, type Draft } from "./workflow.ts";

export type RevisionOrigin = "initial" | "manual" | "autosave" | "restored";
export type RevisionSummary = {
  version: number;
  citation_style: CitationStyle;
  origin: RevisionOrigin;
  restored_from: number | null;
  created_at: string;
  import_id?: string;
  suggestion?: { id: string; edited: boolean };
};
export type DraftRevision = RevisionSummary & { document: Draft };

export const pendingSaveSchema = z.strictObject({
  version: draftVersionSchema,
  operationId: z.uuid(),
  origin: z.enum(["manual", "autosave"]),
  document: draftSchema,
  citationStyle: citationStyleSchema,
});
export type PendingSave = z.infer<typeof pendingSaveSchema>;

export const localDraftSchema = z.strictObject({
  baseVersion: draftVersionSchema,
  document: draftSchema,
  citationStyle: citationStyleSchema,
  pending: pendingSaveSchema.nullable(),
}).refine(({ baseVersion, pending }) => !pending || pending.version === baseVersion);
export type LocalDraft = z.infer<typeof localDraftSchema>;

type SavedDraft = Pick<PendingSave, "version" | "document" | "citationStyle">;

export function isRedundantAutosave(saved: SavedDraft, local: LocalDraft) {
  // A lost response may hide a committed edit. Always resolve its original operation first.
  if (local.pending || saved.version !== local.baseVersion || saved.citationStyle !== local.citationStyle) return false;
  // Parse both sides to normalise JSONB key ordering and the editor's default paragraph attributes.
  const previous = draftSchema.safeParse(saved.document);
  const current = draftSchema.safeParse(local.document);
  return previous.success && current.success && JSON.stringify(previous.data) === JSON.stringify(current.data);
}

type RevisionLine = {
  text: string;
  links: { id: string; end: number; title?: string }[];
};

function revisionRows(document: Draft, catalog: CitationOption[]): RevisionLine[] {
  const citations = new Map(citationLabels(catalog, citedSourceIds(document)).map((option) => [option.id, option]));
  return document.content.flatMap<RevisionLine>((block) => {
    if (block.type === "sectionHeading") return [{ text: block.attrs.title, links: [] }];
    if (block.type === "manuscriptTable") return [{ text: tablePlainText(block.attrs), links: [] }];
    const links: RevisionLine["links"] = [];
    let text = "";
    for (const node of block.content ?? []) {
      if (node.type === "text") text += node.text;
      else if (node.type === "hardBreak") text += "\n";
      else if (node.type === "footnote") text += footnotePlainText(node.attrs.note);
      else {
        const id = node.attrs.sourceId;
        const source = citations.get(id);
        text += source?.inline ?? "[Unresolved citation]";
        links.push({ id, end: text.length, title: source?.title });
      }
    }
    return text ? [{ text, links }] : [];
  });
}

export function revisionLines(document: Draft, catalog: CitationOption[]) {
  return revisionRows(document, catalog).map(line => line.text);
}

export function compareRevisions(selected: DraftRevision, current: DraftRevision, citations: Record<CitationStyle, CitationOption[]>) {
  const before = revisionRows(selected.document, citations[selected.citation_style]);
  const after = revisionRows(current.document, citations[current.citation_style]);
  // The same author and year can refer to a different work. Even a typed
  // imitation of a citation looks identical after rendering.
  const key = ({ text, links }: RevisionLine) => JSON.stringify([text, links.map(({ id, end }) => [id, end])]);
  const { removed, added } = compareRevisionLines(before.map(key), after.map(key));
  const removedText = new Set([...removed].map(index => before[index].text));
  const ambiguous = new Set([...added].map(index => after[index].text).filter(text => removedText.has(text)));
  const sources = new Map<string, number>();
  function display(rows: RevisionLine[], changed: Set<number>) {
    return rows.map(({ text, links }, index) => {
      if (!changed.has(index) || !ambiguous.has(text)) return text;
      let result = "";
      let start = 0;
      for (const { end, id, title } of links) {
        if (!sources.has(id)) sources.set(id, sources.size + 1);
        result += text.slice(start, end) + " [Source " + sources.get(id) + (title ? " · " + title : "") + "]";
        start = end;
      }
      return result + text.slice(start);
    });
  }
  return { removed, added, oldLines: display(before, removed), latestLines: display(after, added) };
}

export function compareRevisionLines(previous: string[], current: string[]) {
  // Align unchanged lines in document order, including repeated text.
  const aligned = Array.from({ length: previous.length + 1 }, () => new Uint16Array(current.length + 1));
  for (let left = previous.length - 1; left >= 0; left--) {
    for (let right = current.length - 1; right >= 0; right--) {
      aligned[left][right] = previous[left] === current[right] ? aligned[left + 1][right + 1] + 1
        : Math.max(aligned[left + 1][right], aligned[left][right + 1]);
    }
  }
  const removed = new Set<number>();
  const added = new Set<number>();
  let left = 0;
  let right = 0;
  while (left < previous.length && right < current.length) {
    if (previous[left] === current[right]) { left++; right++; }
    else if (aligned[left + 1][right] >= aligned[left][right + 1]) removed.add(left++);
    else added.add(right++);
  }
  for (; left < previous.length; left++) removed.add(left);
  for (; right < current.length; right++) added.add(right);
  return { removed, added };
}
