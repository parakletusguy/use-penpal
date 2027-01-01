import type { DiscoveryRecord, SavedSource } from "./workflow.ts";

// A search result may have changed since the OpenAlex record was saved.
// Never attach the saved citation checks to another DOI.
export function literatureMatch(record: DiscoveryRecord, library: SavedSource[]) {
  if ("id" in record) return { saved: library.find(item => item.id === record.id) };
  const byDoi = record.doi && library.find(item => item.doi === record.doi);
  if (byDoi) return { saved: byDoi };
  const byWork = record.workId && library.find(item => item.workId === record.workId);
  if (!byWork) return {};
  if (record.doi && record.doi !== byWork.doi) return { differentDoi: byWork };
  return { saved: byWork };
}

// A verification retry and an independent publication refresh can return in either order.
// Keep the metadata from the caller and the latest check for each matching identifier.
export function withLatestChecks(source: SavedSource, other?: SavedSource): SavedSource {
  if (source.id !== other?.id || !other.publicationStatus ||
      (source.doi && other.doi && source.doi !== other.doi) ||
      (source.workId && other.workId && source.workId !== other.workId)) return source;

  const current = { ...source.publicationStatus };
  const { crossref, openAlex } = other.publicationStatus;
  if (source.doi && source.doi === other.doi && crossref &&
      (!current.crossref || crossref.checkedAt > current.crossref.checkedAt)) current.crossref = crossref;
  if (source.workId && source.workId === other.workId && openAlex &&
      (!current.openAlex || openAlex.checkedAt > current.openAlex.checkedAt)) current.openAlex = openAlex;
  return current.crossref || current.openAlex ? { ...source, publicationStatus: current } : source;
}

export function citationRetry(source: SavedSource) {
  if (source.provider === "manual") return null;
  // An OpenAlex lookup can return 404 before a work is indexed. A later DOI
  // lookup can upgrade the existing Crossref entry without a second save.
  const awaitingMatch = source.provider === "crossref" && !source.workId && source.verification === "unresolved";
  if (source.verification !== "unavailable" && !awaitingMatch) return null;
  if (source.workId) return { action: "save", workId: source.workId } as const;
  return source.doi ? { action: "save-doi", doi: source.doi } as const : null;
}

export function citationGuidance(source: SavedSource) {
  if (source.provider === "manual" && source.verification === "unresolved") {
    return { available: true, message: "Insert citation will label this reference as user supplied." };
  }
  if (source.verification === "verified" && source.reference) {
    return { available: true, message: "Metadata verified. In your draft, place the cursor after the supported sentence and choose Insert citation." };
  }
  if (source.verification === "unresolved" && citationRetry(source)) {
    return { available: false, message: "Only Crossref matched this DOI. Retry verification in Citation checks to look for a matching OpenAlex record." };
  }
  return { available: false, message: source.verification === "unavailable"
    ? "Verification couldn’t finish. Retry the check before inserting this citation."
    : source.verification === "conflict"
      ? "The records disagree. Check the DOI or choose another source before citing."
      : "This source is saved for reading. Citation insertion needs verified metadata." };
}
