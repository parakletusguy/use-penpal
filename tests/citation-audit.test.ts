import assert from "node:assert/strict";
import test from "node:test";
import { auditCitations, citationCounts, type AuditSource } from "../lib/citation-audit.ts";
import { checkDoiLink } from "../lib/doi-link-provider.ts";
import type { Draft } from "../lib/workflow.ts";

const firstId = "a588bf27-cab7-4d69-8fd9-9b641e12cc55";
const secondId = "fc4496e8-a5e0-4894-8af5-410289869d3e";
const missingId = "ce72b3bc-1e95-4908-9742-b430d5c311d5";
const verified: AuditSource = {
  id: firstId, title: "Credit and savings", authors: ["Ada Example"], year: 2024, publication: "Finance Review",
  doi: "10.1234/finance", verification: "verified",
  reference: { type: "article-journal", DOI: "10.1234/finance", title: "Credit and savings", author: [{ family: "Example" }],
    issued: { "date-parts": [[2024]] }, "container-title": "Finance Review" },
};

test("citation audit reports persisted issues at exact draft positions and leaves legitimate repeats alone", () => {
  const cite = (sourceId: string) => ({ type: "citation", attrs: { sourceId } } as const);
  const text = (value: string) => ({ type: "text", text: value } as const);
  const draft: Draft = { type: "doc", content: [
    { type: "paragraph", content: [text("Study A "), cite(firstId), text(", "), cite(firstId), text(". A second claim "), cite(firstId)] },
    { type: "paragraph", content: [text("Study B "), cite(missingId)] },
  ] };
  const manual: AuditSource = { ...verified, id: secondId, title: "Credit & savings", doi: null,
    provider: "manual", manualType: "article-journal", verification: "unresolved", reference: null };
  const issues = auditCitations(draft, [{ ...verified, reference: { ...verified.reference!, "container-title": undefined },
    publication: null }, { ...manual, title: verified.title }], [{
    source_id: firstId, doi: "10.1234/finance", status: "missing", checked_at: "2026-12-03T00:00:00Z",
  }]);
  assert.deepEqual(issues.map(({ kind }) => kind), ["duplicate-citation", "orphan", "missing-fields", "stale-link", "duplicate-reference", "unused"]);
  assert.deepEqual(issues[0].location, { paragraph: 0, offset: 11, ordinal: 2 });
  assert.deepEqual(issues[1].location, { paragraph: 1, offset: 8, ordinal: 1 });
  assert.deepEqual([...citationCounts(draft)], [[firstId, 3], [missingId, 1]]);
});

test("DOI checks stay at the DOI resolver and distinguish a broken identifier from a temporary error", async (t) => {
  const replies = [
    new Response(null, { status: 302, headers: { location: "https://publisher.example/article" } }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 410 }),
    new Response(null, { status: 429 }),
    new Response(null, { status: 403 }),
  ];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://doi.org/10.1234/finance");
    assert.equal(options.redirect, "manual");
    assert.equal(options.method, "HEAD");
    return replies.shift();
  });
  assert.equal(await checkDoiLink("https://example.org/path"), "unavailable");
  for (const status of ["available", "missing", "missing", "unavailable", "unavailable"]) {
    assert.equal(await checkDoiLink("10.1234/finance"), status);
  }
});
