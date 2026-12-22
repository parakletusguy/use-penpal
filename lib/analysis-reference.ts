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

export function matchesAnalysisReference(reference: AnalysisReference, preview: ResultsPreview) {
  if (preview.id !== reference.id) return false;
  if (reference.kind === "source") return reference.text === preview.source;
  if (reference.kind === "caption") return reference.text === preview.table?.caption;
  return true;
}
