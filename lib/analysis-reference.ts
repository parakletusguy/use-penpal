import { z } from "zod";
import type { ResultsPreview } from "./analysis-writing.ts";

export type AnalysisReference = { id: string; kind: "id" | "source" | "caption"; text: string };
const identifier = z.uuid();

// A manuscript can change the method or revision text. Recover the ID first,
// then compare the entire reference with the one generated for the saved run.
export function parseAnalysisReference(value: string): AnalysisReference | null {
  if (value.length > 4096) return null;
  const text = value.trim().replace(/\s+/gu, " ").replace(/ ?· ?/gu, " · ");
  const source = /^Analysis run (\S+)(?: · .*)?$/iu.exec(text);
  const caption = /^.+ · Run (\S+)$/iu.exec(text);
  const token = source?.[1] ?? caption?.[1] ?? text;
  if (!identifier.safeParse(token).success) return null;
  const id = token.toLowerCase();
  return { id, kind: source ? "source" : caption ? "caption" : "id", text: text.replace(token, id) };
}

// A frequency run can have two valid captions. Never reveal categories or
// compare to an unrelated table on the strength of the run ID alone.
export function linkedResultsTable(preview: ResultsPreview, reference?: AnalysisReference) {
  if (!reference) return preview.table;
  if (reference.id !== preview.id || reference.kind !== "caption") return null;
  if (reference.text === preview.frequencyTable?.caption) return preview.frequencyTable;
  if (preview.frequencyTable !== undefined && reference.text !== preview.table?.caption) return null;
  return preview.table;
}

export function matchesAnalysisReference(reference: AnalysisReference, preview: ResultsPreview) {
  if (preview.id !== reference.id) return false;
  if (reference.kind === "source") return reference.text === preview.source;
  if (reference.kind === "caption") return reference.text === linkedResultsTable(preview, reference)?.caption;
  return true;
}
