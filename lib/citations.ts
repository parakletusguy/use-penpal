import Cite from "citation-js";
import { defaultCitationStyle, type CitationStyle, type SavedSource } from "./workflow.ts";

export type CitationOption = {
  id: string;
  title: string;
  inline: string;
  bibliography: string;
  status: "verified" | "user-supplied";
};

function manualReference(source: SavedSource) {
  const author = source.authors.map((name) => {
    const comma = name.indexOf(",");
    const family = name.slice(0, comma).trim();
    const given = name.slice(comma + 1).trim();
    return comma > 0 && family && given ? { family, given } : { literal: name };
  });
  const venue = source.manualType === "article-journal" ? "container-title" : "publisher";
  return {
    type: source.manualType ?? "document",
    title: source.title,
    ...(author.length ? { author } : {}),
    ...(source.year ? { issued: { "date-parts": [[source.year]] } } : {}),
    ...(source.publication ? { [venue]: source.publication } : {}),
    ...(source.url ? { URL: source.url } : {}),
  };
}

export function formatCitations(sources: SavedSource[], citationStyle = defaultCitationStyle): CitationOption[] {
  return sources.flatMap((source) => {
    const manual = source.provider === "manual" && source.verification === "unresolved";
    const reference = manual ? manualReference(source) : source.verification === "verified" ? source.reference : null;
    if (!reference) return [];
    const cite = new Cite({ id: source.id, ...reference });
    const style = { format: "text", template: citationStyle, lang: "en-US" } as const;
    return [{
      id: source.id, title: reference.title, status: manual ? "user-supplied" : "verified",
      inline: cite.format("citation", style).trim(),
      bibliography: cite.format("bibliography", style).trim(),
    }];
  });
}

export function formatCitationStyles(sources: SavedSource[]): Record<CitationStyle, CitationOption[]> {
  return { apa: formatCitations(sources, "apa"), harvard1: formatCitations(sources, "harvard1") };
}
