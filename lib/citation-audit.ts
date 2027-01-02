import { draftParagraphs, type Draft, type SavedSource } from "./workflow.ts";
import { needsCrossrefRefresh, summarizePublicationStatus } from "./publication-status.ts";

export type AuditSource = Pick<SavedSource, "id" | "title" | "authors" | "year" | "publication" |
  "provider" | "manualType" | "doi" | "verification" | "reference" | "publicationStatus">;
export function toAuditSource(source: SavedSource): AuditSource {
  const { id, title, authors, year, publication, provider, manualType, doi, verification, reference, publicationStatus } = source;
  return { id, title, authors, year, publication, provider, manualType, doi, verification, reference, publicationStatus };
}
export type DoiCheck = { source_id: string; doi: string; status: "available" | "missing"; checked_at: string };
export type CitationLocation = { paragraph: number; offset: number; ordinal: number };
export type AuditIssue = {
  key: string;
  kind: "orphan" | "unverified" | "duplicate-citation" | "unused" | "duplicate-reference" | "missing-fields" | "stale-link" | "publication-status";
  title: string;
  detail: string;
  fix: string;
  severity: "needs-source" | "review" | "info";
  source: { id: string; title: string } | null;
  location?: CitationLocation;
  other?: { id: string; title: string };
};

export function canCiteSource(verification: SavedSource["verification"], provider?: string | null) {
  return verification === "verified" || (verification === "unresolved" && provider === "manual");
}

export function citationCounts(document: Draft) {
  const counts = new Map<string, number>();
  for (const { content } of draftParagraphs(document)) {
    for (const node of content ?? []) {
      if (node.type === "citation") counts.set(node.attrs.sourceId, (counts.get(node.attrs.sourceId) ?? 0) + 1);
    }
  }
  return counts;
}

const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function* citationOccurrences(draft: Draft) {
  let section: string | null = null;
  let paragraph = -1;
  for (const block of draft.content) {
    if (block.type === "sectionHeading") section = block.attrs.title;
    if (block.type !== "paragraph") continue;
    paragraph++;
    let offset = 0;
    let ordinal = 0;
    let previousCitation: string | null = null;
    for (const node of block.content ?? []) {
      if (node.type === "citation") {
        const sourceId = node.attrs.sourceId;
        const location = { paragraph, offset, ordinal: ++ordinal };
        yield { sourceId, section, location, repeated: sourceId === previousCitation };
        previousCitation = sourceId;
        offset++;
      } else {
        if (node.type !== "text" || /[^\s,;]/u.test(node.text)) previousCitation = null;
        offset += node.type === "text" ? node.text.length : 1;
      }
    }
  }
}

type CitationUse = {
  source: AuditSource | null;
  locations: { section: string | null; location: CitationLocation }[];
};

export function citationUseIndex(draft: Draft, sources: AuditSource[]) {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const index = new Map<string, CitationUse>();
  for (const { sourceId, section, location } of citationOccurrences(draft)) {
    const entry: CitationUse = index.get(sourceId) ?? { source: byId.get(sourceId) ?? null, locations: [] };
    entry.locations.push({ section, location });
    index.set(sourceId, entry);
  }
  return index;
}

export function matchesCitedSource(source: AuditSource | null, query: string) {
  if (!query.trim()) return true;
  if (!source) return false;
  const search = query.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\/|^doi:\s*/i, "").toLowerCase();
  const reference = source.reference;
  const identifiers = [source.doi, reference?.DOI];
  if (search && identifiers.some((doi) => doi?.toLowerCase().includes(search))) return true;
  if (search.startsWith("10.")) return false;
  const authors = reference?.author?.flatMap(({ given, family, literal }) => [given, family, literal]) ?? [];
  const fields = [source.title, ...source.authors, source.year, reference?.title, ...authors];
  const terms = words(search);
  return Boolean(terms) && words(fields.join(" ")).includes(terms);
}

export function auditCitations(draft: Draft, sources: AuditSource[], checked: DoiCheck[] = []): AuditIssue[] {
  const byId = new Map(sources.map((source) => [source.id, source]));
  const checkedById = new Map(checked.map((check) => [check.source_id, check]));
  const used = new Set<string>();
  const issues: AuditIssue[] = [];
  for (const { sourceId, location, repeated } of citationOccurrences(draft)) {
    const source = byId.get(sourceId);
    const key = location.paragraph + ":" + location.offset;
    used.add(sourceId);
    if (!source) issues.push({
      key, kind: "orphan", title: "Source missing", detail: "This citation no longer points to a source saved in this project.",
      fix: "Remove the citation or replace it with a saved reference.", severity: "needs-source", source: null, location,
    });
    else if (!canCiteSource(source.verification, source.provider) || (source.verification === "verified" && !source.reference)) {
      issues.push({
        key, kind: "unverified", title: "Reference needs verification", detail: "The saved source can’t currently format this citation.",
        fix: "Review the source or replace the citation.", severity: "needs-source", source, location,
      });
    } else if (repeated) issues.push({
      key, kind: "duplicate-citation", title: "Repeated citation", detail: "The same source is cited twice together.",
      fix: "Keep the citation that belongs with the claim and remove the repeat.", severity: "review", source, location,
    });
  }

  const duplicates = new Map<string, AuditSource>();
  for (const source of sources) {
    const author = source.reference?.author?.[0]?.family ?? source.reference?.author?.[0]?.literal ??
      source.authors[0]?.split(",")[0].trim().split(/\s+/).at(-1);
    const year = source.reference?.issued?.["date-parts"]?.[0]?.[0] ?? source.year;
    const identities = [
      ...(source.doi ? ["doi:" + source.doi.trim().toLowerCase()] : []),
      ...(author && year && source.title ? ["metadata:" + JSON.stringify([words(source.title), words(author), year])] : []),
    ];
    const duplicate = identities.map((identity) => duplicates.get(identity)).find(Boolean);
    for (const identity of identities) if (!duplicates.has(identity)) duplicates.set(identity, source);
    if (duplicate) issues.push({
      key: source.id + ":duplicate", kind: "duplicate-reference", title: "Possible duplicate references",
      detail: "These records share a DOI or matching title, first author, and publication year.",
      fix: "Compare both records and use the appropriate reference in the draft.", severity: "review", source, other: duplicate,
    });

    if (!used.has(source.id)) {
      if (canCiteSource(source.verification, source.provider)) issues.push({
        key: source.id + ":unused", kind: "unused", title: "Unused saved reference", detail: "This saved reference is absent from the current draft.",
        fix: "Use it only where it supports a statement in the draft.", severity: "info", source,
      });
      continue;
    }
    const publication = summarizePublicationStatus(source.publicationStatus);
    const refresh = needsCrossrefRefresh(source.publicationStatus);
    if (publication.warning) issues.push({
      key: source.id + ":publication-status", kind: "publication-status", title: publication.label,
      detail: refresh ? "An earlier check may have missed some Crossref notices."
        : "A provider reported an update to this source after publication.",
      fix: refresh ? "Open the saved source and select Check publication status. Review any notices before relying on this source."
        : "Review the notice and check each claim that relies on this source.",
      severity: "review", source,
    });
    const type = source.reference?.type ?? source.manualType;
    const fields = [
      !(source.reference?.title ?? source.title).trim() && "title",
      !author && "author",
      !year && "publication year",
      type === "article-journal" && !(source.reference?.["container-title"] ?? source.publication) && "journal",
      (type === "book" || type === "report") && !(source.reference?.publisher ?? source.publication) && "publisher",
    ].filter(Boolean);
    if (fields.length) issues.push({
      key: source.id + ":fields", kind: "missing-fields", title: "Reference details missing",
      detail: "Missing " + fields.join(", ") + ".", fix: "Review the saved source and use a fuller reference where available.",
      severity: "review", source,
    });
    const check = checkedById.get(source.id);
    if (check?.doi === source.doi && check.status === "missing") issues.push({
      key: source.id + ":link", kind: "stale-link", title: "DOI link did not resolve",
      detail: "The DOI resolver reported this identifier missing on " +
        new Date(check.checked_at).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" }) + ".",
      fix: "Verify the DOI with the publisher and use a corrected source if available.", severity: "review", source,
    });
  }
  return issues;
}
