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

test("irrelevant Crossref updates and duplicate notices never hide a later retraction", () => {
  const doi = "10.1234/paper";
  const stamp = "2026-12-30T00:00:00.000Z";
  const ordinary = Array.from({ length: 30 }, () => ({ type: "new_version" }));
  const correction = { DOI: "10.1234/correction", type: "erratum" };
  const retraction = { DOI: "10.1234/retracted", type: "retraction", source: "retraction-watch" };
  const check = (updates: unknown[]) => crossrefPublicationStatus(doi, { DOI: doi, "updated-by": updates }, stamp);
  assert.deepEqual(check(ordinary)?.crossref, { checkedAt: stamp, notices: [], allUpdatesChecked: true });
  assert.equal(summarizePublicationStatus(check(ordinary)).label, "No publication alerts reported by Crossref");
  for (const preceding of [ordinary, Array(30).fill(correction)]) {
    const status = check([...preceding, retraction]);
    assert.equal(status?.crossref?.notices.length, preceding === ordinary ? 1 : 2);
    assert.deepEqual(status?.crossref?.notices.at(-1),
      { kind: "retraction", doi: retraction.DOI, date: null, origin: "retraction-watch" });
    assert.equal(status?.crossref?.truncated, undefined);
    assert.match(summarizePublicationStatus(status).label, /Retraction notice/);
  }
});

test("a bounded list keeps each publication alert kind in provider order and warns about omitted details", () => {
  const doi = "10.1234/paper";
  const stamp = "2026-12-30T00:00:00.000Z";
  const corrections = Array.from({ length: 30 }, (_, i) => ({ type: "correction", DOI: "10.1234/c" + i }));
  const check = (updates: unknown[]) => crossrefPublicationStatus(doi, { DOI: doi, "updated-by": updates }, stamp);
  const exact = check([...corrections, corrections[0], { type: "unknown" }]);
  assert.equal(exact?.crossref?.notices.length, 30);
  assert.equal(summarizePublicationStatus(exact).label, "Correction notice");
  const overflow = check([...corrections, { type: "correction", DOI: "10.1234/c30" }]);
  assert.equal(overflow?.crossref?.notices.length, 30);
  assert.equal(overflow?.crossref?.truncated, true);
  const late = ["withdrawal", "retraction", "partial_retraction", "reinstatement", "expression_of_concern"];
  const result = check([...corrections, ...late.map(type => ({ type, DOI: "10.1234/" + type }))]);
  const shown = result?.crossref?.notices;
  assert.equal(shown?.length, 30);
  assert.deepEqual(shown?.slice(0, 25).map(item => item.doi), corrections.slice(0, 25).map(item => item.DOI));
  assert.deepEqual(shown?.slice(25).map(item => item.kind),
    ["withdrawal", "retraction", "partial-retraction", "reinstatement", "expression-of-concern"]);
  assert.deepEqual(shown?.slice(25).map(item => item.doi), late.map(type => "10.1234/" + type));
  const summary = summarizePublicationStatus(result);
  assert.equal(summary.warning, true);
  assert.match(summary.label, /Retraction notice/);
  assert.match(summary.label, /Additional Crossref notices omitted/);
});
