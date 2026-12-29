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

export function citationGuidance(source: SavedSource) {
  if (source.provider === "manual" && source.verification === "unresolved") {
    return { available: true, message: "Insert citation will label this reference as user supplied." };
  }
  if (source.verification === "verified" && source.reference) {
    return { available: true, message: "Metadata verified. In your draft, place the cursor after the supported sentence and choose Insert citation." };
  }
  return { available: false, message: source.verification === "unavailable"
    ? "Verification couldn’t finish. Retry the check before inserting this citation."
    : source.verification === "conflict"
      ? "The records disagree. Check the DOI or choose another source before citing."
      : "This source is saved for reading. Citation insertion needs verified metadata." };
}
