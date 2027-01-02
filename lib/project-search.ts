import { z } from "zod";
import { tablePlainText } from "./manuscript-table.ts";
import { draftVersionSchema, footnotePlainText, projectIdSchema, type Draft } from "./workflow.ts";

export const projectSearchKinds = ["all", "draft", "sources", "notes"] as const;
export type ProjectSearchKind = typeof projectSearchKinds[number];
type ResultKind = Exclude<ProjectSearchKind, "all">;
export const resultLabels = { draft: "Manuscript", sources: "Saved sources", notes: "Project notes" } as const;
export const projectSearchLimit = 20;
export const projectSearchInput = z.strictObject({
  query: z.string().trim().min(2).max(120), kind: z.enum(projectSearchKinds),
});
export type ProjectSearchInput = z.infer<typeof projectSearchInput>;
export type ProjectSearchResult = { kind: ResultKind; id: string; title: string; excerpt: string };
export type ProjectSearchResponse = { results: ProjectSearchResult[]; limited: ResultKind[] };

export const outlineId = z.string().regex(/^[a-z][a-z0-9-]{0,71}$/);
export const projectNoteInput = z.strictObject({
  id: projectIdSchema, version: draftVersionSchema.nullable(), title: z.string().trim().min(1).max(140),
  body: z.string().trim().min(1).max(4000), section_id: outlineId.nullable(), source_id: projectIdSchema.nullable(),
});
export type ProjectNoteInput = z.infer<typeof projectNoteInput>;
export type ProjectNote = Omit<ProjectNoteInput, "version"> & { version: number; updated_at: string };
export type ProjectNoteSummary = Pick<ProjectNote, "id" | "title" | "updated_at">;

const compact = (text: string) => text.trim().replace(/\s+/g, " ");

export function projectSearchExcerpt(text: string, query: string) {
  const content = compact(text);
  const index = content.toLowerCase().indexOf(compact(query).toLowerCase());
  const start = Math.max(0, index - 55);
  const end = start + Math.max(170, query.length + 80);
  const segment = content.slice(start, end).trim();
  return (start > 0 ? "…" : "") + segment + (end < content.length ? "…" : "");
}

export function findDraftSections(document: Draft, query: string): ProjectSearchResult[] {
  const titleMatches = new Map<string, ProjectSearchResult>();
  const bodyMatches = new Map<string, ProjectSearchResult>();
  const needle = compact(query).toLowerCase();
  let heading: { id: string; title: string } = { id: "", title: "Opening text" };
  for (const block of document.content) {
    if (block.type === "sectionHeading") {
      heading = block.attrs;
      if (compact(heading.title).toLowerCase().includes(needle)) {
        titleMatches.set(heading.id, { kind: "draft", id: heading.id, title: heading.title, excerpt: "" });
      }
      continue;
    }
    if (bodyMatches.has(heading.id)) continue;
    const body = block.type === "manuscriptTable" ? tablePlainText(block.attrs)
      : (block.content ?? []).map((node) => node.type === "text" ? node.text :
        node.type === "footnote" ? footnotePlainText(node.attrs.note) + " " : " ").join("");
    if (compact(body).toLowerCase().includes(needle)) {
      bodyMatches.set(heading.id, { kind: "draft", id: heading.id, title: heading.title,
        excerpt: projectSearchExcerpt(body, query) });
    }
  }
  return [
    ...[...titleMatches].map(([id, result]) => bodyMatches.get(id) ?? result),
    ...[...bodyMatches.values()].filter(({ id }) => !titleMatches.has(id)),
  ];
}
