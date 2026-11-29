import Cite from "citation-js";
import type { SavedSource } from "./workflow.ts";

export type CitationOption = {
  id: string;
  title: string;
  inline: string;
  bibliography: string;
};

export function formatCitations(sources: SavedSource[]): CitationOption[] {
  return sources.flatMap((source) => {
    if (source.verification !== "verified" || !source.reference) return [];
    const cite = new Cite({ id: source.id, ...source.reference });
    const style = { format: "text", template: "apa", lang: "en-US" } as const;
    return [{
      id: source.id, title: source.reference.title,
      inline: cite.format("citation", style).trim(),
      bibliography: cite.format("bibliography", style).trim(),
    }];
  });
}
