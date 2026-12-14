import Cite from "citation-js";
import { citationLabels, type CitationOption } from "./citation-labels.ts";
import { defaultCitationStyle, type CitationStyle, type SavedSource } from "./workflow.ts";

export type { CitationOption } from "./citation-labels.ts";

// Extend the bundled Cite Them Right style's locator slot for journals that use
// article numbers. Keep the original style, its attribution and page labels intact.
const styles = Cite.plugins.config.get("@csl").styles;
const pages = '<text macro="pages"/>';
styles.add("penpal-harvard-article", styles.get("harvard1").replace(pages,
  '<choose><if type="article-journal" variable="number" match="all">' +
  '<text variable="number" prefix="Article "/></if><else>' + pages + '</else></choose>'));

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

function catalog(sources: SavedSource[], citationStyle: CitationStyle, onFailure?: (source: SavedSource) => void) {
  const options: CitationOption[] = [];
  const groups = new Map<string, { option: CitationOption; record: object; date: string }[]>();
  const template = citationStyle === "harvard1" ? "penpal-harvard-article" : "apa";
  const style = { format: "text", template, lang: "en-US" } as const;
  for (const source of sources) {
    const manual = source.provider === "manual" && source.verification === "unresolved";
    const reference = manual ? manualReference(source) : source.verification === "verified" ? source.reference : null;
    if (!reference) continue;
    try {
      const record = { ...reference, id: source.id };
      const cite = new Cite(record);
      const option: CitationOption = {
        id: source.id, title: reference.title, status: manual ? "user-supplied" : "verified",
        inline: cite.format("citation", style).trim(),
        bibliography: cite.format("bibliography", style).trim(),
      };
      options.push(option);
      const year = reference.issued?.["date-parts"][0][0];
      const date = year ? String(year) : citationStyle === "apa" ? "n.d." : "no date";
      if (!reference.author?.length || !option.inline.endsWith(", " + date + ")") ||
        !option.bibliography.includes("(" + date + ")")) continue;
      // Two different teams can render as the same "et al.". Compare the
      // ordered name fields rather than treating those as the same authors.
      const authors = reference.author.map((name) => [
        name.family, name.given, "suffix" in name ? name.suffix : null, name.literal,
      ]);
      const key = JSON.stringify([authors, date]).normalize("NFC").toLowerCase();
      const group = groups.get(key) ?? [];
      group.push({ option, record, date });
      groups.set(key, group);
    } catch (error) {
      if (!onFailure) throw error;
      onFailure(source);
    }
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Resolve ties deterministically even when database row order changes.
    group.sort((a, b) => a.option.id.localeCompare(b.option.id, "en"));
    const entries = new Cite(group.map(({ record }) => record))
      .format("bibliography", { ...style, asEntryArray: true });
    const ranks = new Map(entries.map(([id], index) => [id, index]));
    for (const { option, date } of group) {
      option.yearGroup = { id: group[0].option.id, order: ranks.get(option.id)!, date };
    }
  }
  return options;
}

export function formatCitations(sources: SavedSource[], citationStyle = defaultCitationStyle,
  onFailure?: (source: SavedSource) => void): CitationOption[] {
  const options = catalog(sources, citationStyle, onFailure);
  return citationLabels(options, options.map(({ id }) => id));
}

export function citationCatalog(sources: SavedSource[]): Record<CitationStyle, CitationOption[]> {
  return { apa: catalog(sources, "apa"), harvard1: catalog(sources, "harvard1") };
}

export function formatCitationStyles(sources: SavedSource[]): Record<CitationStyle, CitationOption[]> {
  return { apa: formatCitations(sources, "apa"), harvard1: formatCitations(sources, "harvard1") };
}
