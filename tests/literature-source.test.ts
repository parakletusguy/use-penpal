import assert from "node:assert/strict";
import test from "node:test";
import { citationGuidance, citationRetry, literatureMatch, withLatestChecks } from "../lib/literature-source.ts";
import { resolveDoi } from "../lib/providers.ts";
import type { DiscoveryRecord, SavedSource } from "../lib/workflow.ts";

const result: DiscoveryRecord = {
  workId: "W10", doi: "10.1234/current", title: "Study", authors: ["A. Doe"], year: 2026,
  publication: null, abstract: null, retrievedAt: "2026-12-28T00:00:00Z", url: null,
};
const verified: SavedSource = {
  ...result, id: "saved", verification: "verified", verifiedAt: result.retrievedAt,
  reference: { DOI: result.doi!, title: result.title, type: "article-journal", author: [{ family: "Doe" }],
    issued: { "date-parts": [[2026]] } },
};

test("a changed or newly supplied DOI never borrows checks from a saved OpenAlex work", () => {
  for (const doi of ["10.1234/old", null]) {
    const previous = { ...verified, doi };
    assert.deepEqual(literatureMatch(result, [previous]), { differentDoi: previous });
  }
  const other = { ...verified, id: "previous", doi: "10.1234/old" };
  assert.equal(literatureMatch(result, [other, verified]).saved, verified);
});

test("saved links use the exact ID while search results can match across providers", () => {
  const another = { ...verified, id: "another" };
  assert.equal(literatureMatch(another, [verified]).saved, undefined);
  assert.equal(literatureMatch({ ...result, workId: null }, [verified]).saved, verified);
  assert.equal(literatureMatch({ ...result, doi: null }, [verified]).saved, verified);
  assert.deepEqual(literatureMatch({ ...result, doi: null, workId: null }, [verified]), {});
});

test("literature only suggests insertion for verified references or user-supplied entries", () => {
  assert.equal(citationGuidance(verified).available, true);
  assert.match(citationGuidance(verified).message, /Insert citation/);
  assert.equal(citationGuidance({ ...verified, reference: null }).available, false);
  for (const verification of ["conflict", "unresolved", "unavailable"] as const) {
    assert.equal(citationGuidance({ ...verified, verification }).available, false);
  }
  const manual = citationGuidance({ ...verified, provider: "manual", verification: "unresolved", reference: null });
  assert.equal(manual.available, true);
  assert.match(manual.message, /user supplied/);
});

test("a matching search can retry a saved Crossref-only DOI after OpenAlex gains the record", async (t) => {
  const doi = result.doi!;
  let indexed = false;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.hostname === "api.openalex.org") {
      return indexed ? Response.json({ id: "https://openalex.org/W10", doi, display_name: result.title,
        authorships: [{ author: { display_name: "A. Doe" } }], publication_year: 2026 })
        : new Response(null, { status: 404 });
    }
    assert.equal(url.hostname, "api.crossref.org");
    return Response.json({ message: { DOI: doi, title: [result.title], type: "journal-article",
      author: [{ family: "Doe", given: "A." }], published: { "date-parts": [[2026]] } } });
  });
  const first = await resolveDoi(doi);
  assert.equal(first?.verification.status, "unresolved");
  const partial: SavedSource = { ...first!.record, id: verified.id, verification: first!.verification.status,
    reference: null, verifiedAt: null };
  const saved = literatureMatch(result, [partial]).saved!;
  assert.equal(saved.provider, "crossref");
  assert.equal(citationGuidance(saved).available, false);
  const retry = citationRetry(saved);
  assert.deepEqual(retry, { action: "save-doi", doi });
  assert.ok(retry && "doi" in retry);
  indexed = true;
  const second = await resolveDoi(retry.doi);
  assert.equal(second?.verification.status, "verified");
  const recovered: SavedSource = { ...second!.record, id: partial.id, verification: second!.verification.status,
    reference: second!.verification.reference, verifiedAt: result.retrievedAt };
  assert.equal(citationGuidance(literatureMatch(partial, [recovered]).saved!).available, true);
  assert.equal(citationRetry(recovered), null);
});

test("retry uses the saved identifier and excludes conflicts, manual records and incomplete matches", () => {
  const partial: SavedSource = { ...verified, provider: "crossref", workId: null, verification: "unresolved",
    reference: null, verifiedAt: null };
  assert.deepEqual(citationRetry({ ...partial, verification: "unavailable" }), { action: "save-doi", doi: partial.doi });
  assert.deepEqual(citationRetry({ ...verified, verification: "unavailable" }), { action: "save", workId: "W10" });
  assert.equal(citationRetry({ ...partial, verification: "conflict" }), null);
  assert.equal(citationRetry({ ...partial, provider: "manual" }), null);
  assert.equal(citationRetry({ ...partial, doi: null }), null);
  assert.equal(citationRetry({ ...verified, verification: "unresolved" }), null);
});

test("out-of-order verification and refresh keep the latest check for each provider", () => {
  const earlier = "2026-12-30T12:00:00.000Z";
  const later = "2026-12-30T12:00:01.000Z";
  const retraction = { kind: "retraction", doi: "10.1234/alert", origin: "publisher", date: null } as const;
  const retry = { ...verified, publicationStatus: {
    crossref: { checkedAt: earlier, notices: [] }, openAlex: { checkedAt: later, retracted: true },
  } };
  const refresh: SavedSource = { ...verified, verification: "unavailable", reference: null, publicationStatus: {
    crossref: { checkedAt: later, notices: [retraction] }, openAlex: { checkedAt: earlier, retracted: false },
  } };
  const expected = { crossref: refresh.publicationStatus!.crossref, openAlex: retry.publicationStatus.openAlex };
  assert.deepEqual(withLatestChecks(retry, refresh), { ...retry, publicationStatus: expected });
  assert.deepEqual(withLatestChecks(refresh, retry), { ...refresh, publicationStatus: expected });
  const doiOnly = { ...refresh, workId: null, publicationStatus: { crossref: expected.crossref } };
  assert.deepEqual(withLatestChecks(retry, doiOnly).publicationStatus, expected);
  assert.deepEqual(withLatestChecks(verified, refresh).publicationStatus, refresh.publicationStatus);
  assert.deepEqual(withLatestChecks(retry, { ...refresh, id: "different" }), retry);
  assert.deepEqual(withLatestChecks(retry, { ...refresh, doi: "10.1234/different" }), retry);
  assert.deepEqual(withLatestChecks(retry, { ...refresh, workId: "W11" }), retry);
  const renewed = { ...retry, publicationStatus: { openAlex: { checkedAt: "2026-12-30T12:00:02.000Z", retracted: false } } };
  assert.deepEqual(withLatestChecks(retry, renewed).publicationStatus?.openAlex, renewed.publicationStatus.openAlex);
});
