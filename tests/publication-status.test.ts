import assert from "node:assert/strict";
import test from "node:test";
import { crossrefPublicationStatus, toDiscoveryRecord } from "../lib/providers.ts";
import { summarizePublicationStatus } from "../lib/publication-status.ts";

test("publication notices require matching source identity and preserve provider provenance", () => {
  const doi = "10.1234/paper";
  const stamp = "2026-12-03T12:00:00.000Z";
  const correction = { DOI: "10.1234/ERRATUM", type: "erratum", source: "publisher",
    updated: { "date-time": "2026-01-01T00:00:00Z" } };
  const work = { DOI: doi, "updated-by": [correction, correction,
    { DOI: "https://example.org/unrelated", type: "retraction", source: "retraction-watch" },
    { DOI: "10.1234/reinstate", type: "reinstatement" },
    { DOI: "10.1234/ordinary-version", type: "new_version" }],
    "update-to": [{ DOI: "10.1234/different-work", type: "withdrawal" }] };
  const status = crossrefPublicationStatus(doi, work, stamp);
  assert.deepEqual(status?.crossref?.notices, [
    { doi: "10.1234/erratum", kind: "correction", origin: "publisher", date: "2026-01-01" },
    { doi: null, kind: "retraction", origin: "retraction-watch", date: null },
    { doi: "10.1234/reinstate", kind: "reinstatement", origin: null, date: null },
  ]);
  assert.equal(crossrefPublicationStatus("10.1234/other", work, stamp), undefined);
  assert.equal(crossrefPublicationStatus(doi, { ...work, "updated-by": "invalid" }, stamp), undefined);
  assert.deepEqual(summarizePublicationStatus(status),
    { warning: true, label: "Correction notice · Retraction notice · Reinstatement notice" });
});

test("unknown coverage differs from a provider reporting no alerts", () => {
  const stamp = "2026-12-03T12:00:00.000Z";
  const work = { id: "https://openalex.org/W314", display_name: "Example report" };
  assert.equal(summarizePublicationStatus(toDiscoveryRecord(work, stamp)?.publicationStatus).label, "Retraction status unknown");
  const openAlex = toDiscoveryRecord({ ...work, is_retracted: false }, stamp)?.publicationStatus;
  assert.equal(summarizePublicationStatus(openAlex).label, "No retraction reported by OpenAlex");
  const retracted = toDiscoveryRecord({ ...work, is_retracted: true }, stamp)?.publicationStatus;
  assert.deepEqual(summarizePublicationStatus(retracted), { warning: true, label: "Retraction reported by OpenAlex" });
});
