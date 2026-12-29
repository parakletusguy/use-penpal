import assert from "node:assert/strict";
import test from "node:test";
import { citationGuidance, literatureMatch } from "../lib/literature-source.ts";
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
