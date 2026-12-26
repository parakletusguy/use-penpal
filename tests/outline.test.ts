import assert from "node:assert/strict";
import test from "node:test";
import { auditCitations } from "../lib/citation-audit.ts";
import { readClaimSpan } from "../lib/claims.ts";
import { outlineOf, reviseOutline, startManuscript, withPathwayOutline } from "../lib/outline.ts";
import { draftParagraphs, draftSchema, pathwayIds, projectInput, type Draft } from "../lib/workflow.ts";

const sourceId = "639dd174-2504-4473-8741-8aad43a930e3";
const claim = "Credit access remained uneven";
const legacy: Draft = { type: "doc", content: [
  { type: "paragraph" },
  { type: "paragraph", content: [{ type: "text", text: claim }, { type: "citation", attrs: { sourceId } }] },
] };

test("pathways offer distinct, valid study-mode and variant outlines", () => {
  const defaults = pathwayIds.map((pathway) => startManuscript(pathway, "proposal"));
  for (const document of defaults) assert.equal(draftSchema.safeParse(document).success, true);
  assert.equal(new Set(defaults.map((document) => JSON.stringify(outlineOf(document)))).size, 4);
  assert.ok(outlineOf(startManuscript("masters", "completed")).some(({ title }) => title === "Results"));
  assert.ok(!outlineOf(startManuscript("masters", "proposal")).some(({ title }) => title === "Results"));
  assert.ok(outlineOf(startManuscript("doctoral", "completed", "article-based")).some(({ title }) => title === "Article 1"));
  assert.ok(outlineOf(startManuscript("paper", "completed", "theoretical")).some(({ title }) => title === "Argument"));
  assert.equal(projectInput.safeParse({ id: sourceId, title: "New research", pathway: "paper", mode: "proposal",
    consent: "on", template: "article-based" }).success, false);
});

test("legacy paragraphs and citation positions survive adding an outline", () => {
  const document = withPathwayOutline(legacy, "undergraduate", "proposal");
  assert.deepEqual(draftParagraphs(document), legacy.content);
  assert.equal(readClaimSpan(document, { paragraph: 1, from: 0, to: claim.length })?.text, claim);
  assert.deepEqual(auditCitations(document, [])[0]?.location, { paragraph: 1, offset: claim.length, ordinal: 1 });
  assert.strictEqual(withPathwayOutline(document, "undergraduate", "proposal"), document);
});

test("an outline edit cannot retarget a missing section or turn a subsection into a chapter", () => {
  const doc = startManuscript("masters", "completed");
  const subsection = outlineOf(doc).find(h => h.level === 2);
  assert.ok(subsection);
  assert.strictEqual(reviseOutline(doc, { action: "rename", id: "removed", title: "Another heading" }), doc);
  for (const parent of ["removed", subsection.id]) {
    assert.strictEqual(reviseOutline(doc, { action: "add", id: "additional", parent, title: "Sampling" }), doc);
  }
  assert.notStrictEqual(reviseOutline(doc, { action: "add", id: "additional", title: "Sampling" }), doc);
});

test("moving and renaming a chapter preserves its draft blocks, citation IDs, and subsections", () => {
  const document = withPathwayOutline(legacy, "masters", "proposal");
  const moved = reviseOutline(document, { action: "move", id: "literature", direction: 1 });
  const headings = outlineOf(moved).map(({ id }) => id);
  assert.ok(headings.indexOf("methods") < headings.indexOf("literature"));
  assert.equal(headings[headings.indexOf("literature") + 1], "framework");
  const renamed = reviseOutline(moved, { action: "rename", id: "literature", title: "Evidence review" });
  const added = reviseOutline(renamed, { action: "add", id: "new-review-section", title: "Local studies", parent: "literature" });
  assert.equal(draftSchema.safeParse(added).success, true);
  const start = added.content.findIndex((block) => block.type === "sectionHeading" && block.attrs.id === "literature");
  assert.deepEqual(added.content.slice(start + 1, start + 3), legacy.content);
  assert.equal(outlineOf(added).find(({ id }) => id === "literature")?.title, "Evidence review");
  assert.equal(outlineOf(added).find(({ id }) => id === "new-review-section")?.level, 2);
});
