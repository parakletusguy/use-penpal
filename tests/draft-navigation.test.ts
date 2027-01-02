import assert from "node:assert/strict";
import test from "node:test";
import { auditCitations, citationUseIndex, matchesCitedSource, type AuditSource } from "../lib/citation-audit.ts";
import { draftOverview } from "../lib/draft-overview.ts";
import type { Draft } from "../lib/workflow.ts";

const source: AuditSource = {
  id: "fac6ad34-a738-413e-a6d1-984a69ea3881", title: "Class size and learning", authors: ["A. Béllo"],
  year: 2026, publication: "Learning Studies", doi: "10.1234/learn", verification: "verified",
  reference: { DOI: "10.1234/learn", title: "Class size and learning", type: "article-journal",
    author: [{ given: "Ada", family: "Béllo" }], issued: { "date-parts": [[2026]] } },
};
const citation = { type: "citation" as const, attrs: { sourceId: source.id } };
const intro = { type: "sectionHeading" as const, attrs: { id: "intro", title: "Introduction", level: 1 as const } };
const results = { type: "sectionHeading" as const, attrs: { id: "results", title: "Results", level: 1 as const } };
const para = { type: "paragraph" as const, content: [{ type: "text" as const, text: "First study " }, citation] };
const empty = { type: "paragraph" as const };
const before: Draft = { type: "doc", content: [intro, para, results, empty] };

test("resumption follows section IDs and ignores reordering and editor placeholders", () => {
  const reordered: Draft = { type: "doc", content: [results, intro, { ...para, attrs: { listKind: null } }] };
  assert.deepEqual(draftOverview(reordered, before).map(s => s.changed), [false, false]);
  const changed: Draft = { type: "doc", content: [results, { type: "manuscriptTable",
    attrs: { caption: "Survey", firstRowHeader: false, rows: [["Value"]] } }, intro, para] };
  assert.deepEqual(draftOverview(changed, before).map(s => [s.id, s.words, s.tables, s.citations, s.changed]),
    [["results", 0, 1, 0, true], ["intro", 2, 0, 1, false]]);
  assert.ok(draftOverview(changed).every(section => !section.changed));
  assert.ok(draftOverview(before, changed)[1].changed);
});

test("citation use stays navigable across hard breaks and repeated sources, including missing records", () => {
  const doc: Draft = { type: "doc", content: [intro, para, results, { type: "paragraph", content: [
    { type: "text", text: "📝" }, { type: "hardBreak" }, citation, { type: "text", text: ", " }, citation,
  ] }] };
  const entry = citationUseIndex(doc, [source]).get(source.id)!;
  assert.deepEqual(entry.locations.map(({ section, location: l }) => [section, l.paragraph, l.offset, l.ordinal]),
    [["Introduction", 0, 12, 1], ["Results", 1, 3, 1], ["Results", 1, 6, 2]]);
  assert.equal(citationUseIndex(doc, []).get(source.id)?.source, null);
  assert.equal(auditCitations(doc, []).filter(issue => issue.kind === "orphan").length, 3);
  assert.deepEqual(auditCitations(doc, [source]).find(issue => issue.kind === "duplicate-citation")?.location, entry.locations[2].location);
  for (const query of ["ada", "bello", "size and", "https://doi.org/10.1234/LEARN"]) assert.ok(matchesCitedSource(entry.source, query));
  assert.equal(matchesCitedSource(entry.source, "10.1234/other"), false);
});
