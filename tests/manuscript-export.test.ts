import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import { extractText, getDocumentProxy } from "unpdf";
import { assessExportReadiness, exportFindingTargets, formatReadinessReport, previewBlockers } from "../lib/export-readiness.ts";
import { defaultExportSettings, exportFilename } from "../lib/export-settings.ts";
import { renderManuscriptDocx } from "../lib/manuscript-docx.ts";
import { formatExportWarnings, normalizeManuscript, prepareManuscriptExport } from "../lib/manuscript-export.ts";
import { extractManuscript } from "../lib/manuscript-extraction.ts";
import { importedBlocks } from "../lib/manuscript-import.ts";
import { pdfFontWarning, renderManuscriptPdf } from "../lib/manuscript-pdf.ts";
import { startManuscript } from "../lib/outline.ts";
import { findDraftSections } from "../lib/project-search.ts";
import type { DraftRevision } from "../lib/revision-model.ts";
import type { ReviewFinding, ReviewReport } from "../lib/review-model.ts";
import { readClaimSpan } from "../lib/claims.ts";
import { applyWritingText, readWritingSelection } from "../lib/writing-suggestions.ts";
import { citedSourceIds, draftSchema, pathwayIds, type Draft, type SavedSource } from "../lib/workflow.ts";

const verifiedId = "30d880a6-0a2c-483e-a404-0189759ea54b";
const manualId = "beb298ae-80a0-4c5c-b93f-b7172da0ffc4";
const missingId = "6db7f985-62de-4eeb-bd70-8a8c3b04ad61";
const date = "2026-12-04T10:00:00Z";
const verified: SavedSource = {
  id: verifiedId, title: "Rural finance study", authors: ["Ada Example"], year: 2024, publication: "Evidence Review",
  url: "https://example.org/research", retrievedAt: date, doi: "10.1234/example", workId: "W1234",
  abstract: null, verification: "verified", verifiedAt: date,
  reference: {
    type: "article-journal", title: "Rural finance study", author: [{ family: "Example", given: "Ada" }],
    issued: { "date-parts": [[2024]] }, "container-title": "Evidence Review", DOI: "10.1234/example",
  },
};
const manual: SavedSource = {
  ...verified, id: manualId, title: "Community guidance", authors: ["Research office"], publication: "Community Office",
  provider: "manual", manualType: "report", doi: null, workId: null, url: null, reference: null, verification: "unresolved", verifiedAt: null,
};
const project = { title: "Access & evidence – Étude", pathway: "masters", mode: "proposal" } as const;
const draft: Draft = { type: "doc", content: [
  { type: "sectionHeading", attrs: { id: "introduction", title: "Introduction", level: 1 } },
  { type: "sectionHeading", attrs: { id: "context", title: "Local context", level: 2 } },
  { type: "paragraph", content: [{ type: "text", text: "Evidence < policy & practice", marks: [{ type: "bold" }, { type: "italic" }] },
    { type: "hardBreak" }, { type: "text", text: "Reported by " }, { type: "citation", attrs: { sourceId: verifiedId } },
    { type: "text", text: " and " }, { type: "citation", attrs: { sourceId: manualId } }, { type: "text", text: " " },
    { type: "citation", attrs: { sourceId: missingId } }] },
  { type: "sectionHeading", attrs: { id: "references", title: "References", level: 1 } },
  { type: "sectionHeading", attrs: { id: "appendices", title: "Appendices", level: 1 } },
] };
const revision: DraftRevision = { version: 3, document: draft, citation_style: "apa", origin: "manual", restored_from: null, created_at: date };

test("list items keep their citations and edit spans, native Word numbering and PDF sequence", async () => {
  const item = (listKind: "number" | "bullet", text: string) => ({
    type: "paragraph" as const, attrs: { listKind }, content: [{ type: "text" as const, text }],
  });
  const first = "Compare group means";
  const document: Draft = { type: "doc", content: [
    draft.content[0], { ...item("number", first), content: [
      { type: "text", text: first, marks: [{ type: "bold" }] }, { type: "citation", attrs: { sourceId: verifiedId } },
    ] },
    item("number", "Report uncertainty"), item("bullet", "Explain assumptions"),
    item("number", "New objective"), { type: "paragraph" }, item("number", "After a gap"),
    draft.content[1], item("number", "After a heading"),
  ] };
  const span = { paragraph: 0, from: 0, to: first.length };
  assert.deepEqual(readClaimSpan(document, span), { text: first, sources: [verifiedId] });
  const edited = applyWritingText(document, span, first, "Compare the two means");
  assert.ok(edited);
  assert.deepEqual(citedSourceIds(edited), [verifiedId]);
  const exported = prepareManuscriptExport(project, { ...revision, document: edited },
    normalizeManuscript(edited, project), [verified]);
  const markers = exported.blocks.flatMap(block => block.kind === "body" && block.list ? [block.list.label] : []);
  assert.deepEqual(markers, ["1.", "2.", "•", "1.", "1.", "1."]);
  const bytes = renderManuscriptDocx(exported);
  const restored = await extractManuscript(bytes, "docx");
  assert.equal(restored.state, "ready");
  const restoredBlocks = restored.sections.flatMap(importedBlocks);
  assert.deepEqual(restoredBlocks.flatMap(block => block.type === "paragraph" && block.attrs?.listKind
    ? [block.attrs.listKind] : []), ["number","number","bullet","number","number","number"]);
  const parts = unzipSync(bytes);
  const word = strFromU8(parts["word/document.xml"]);
  const numbering = strFromU8(parts["word/numbering.xml"]);
  new SaxesParser({ xmlns: true }).write(numbering).close();
  assert.match(numbering, /w:numFmt w:val="bullet"/);
  assert.match(numbering, /w:numFmt w:val="decimal"/);
  assert.match(strFromU8(parts["word/_rels/document.xml.rels"]), /Target="numbering.xml"/);
  assert.match(strFromU8(parts["[Content_Types].xml"]), /numbering\+xml/);
  assert.deepEqual(Array.from(word.matchAll(/<w:numId w:val="(\d+)"\/>/g), match => match[1]), ["1","1","2","3","4","5"]);
  assert.match(word, /<w:hyperlink/);
  const pdf = await getDocumentProxy(new Uint8Array(await renderManuscriptPdf(exported)));
  try {
    const text = (await extractText(pdf, { mergePages: true })).text.replace(/\s+/g, " ");
    assert.match(text, /1\.\s*Compare the two means.*Example, 2024.*2\.\s*Report uncertainty.*•\s*Explain assumptions/);
    assert.match(text, /1\.\s*New objective.*1\.\s*After a gap.*1\.\s*After a heading/);
  } finally { await pdf.loadingTask.destroy(); }
});

test("list styles reject invalid input and leave ordinary draft revisions unchanged", () => {
  const paragraph = (listKind: unknown) => ({ type: "doc", content: [{ type: "paragraph", attrs: { listKind } }] });
  assert.equal(draftSchema.safeParse(paragraph("unexpected")).success, false);
  assert.deepEqual(draftSchema.parse(paragraph(null)), { type: "doc", content: [{ type: "paragraph" }] });
  const recovered = normalizeManuscript({ type: "doc", content: [
    { type: "paragraph", attrs: { listKind: "number" }, content: [{ type: "text", text: "First objective" }] },
    { type: "obsolete" },
  ] }, project);
  assert.ok(recovered.recovered);
  assert.ok(recovered.document.content.some(block => block.type === "paragraph" && block.attrs?.listKind === "number"));
});

test("DOCX export opens as editable Word XML with stable citations, styles and page numbers", async () => {
  const normalized = normalizeManuscript(draft, project);
  const exported = prepareManuscriptExport(project, revision, normalized, [verified, manual]);
  assert.equal(exported.filename, "Access & evidence – Étude - revision 4.docx");
  assert.equal(exported.referenceCount, 2);
  const bytes = renderManuscriptDocx(exported);
  assert.deepEqual(bytes, renderManuscriptDocx(exported));
  const entries = unzipSync(bytes);
  const xml = strFromU8(entries["word/document.xml"]);
  for (const value of Object.values(entries)) {
    const parser = new SaxesParser({ xmlns: true });
    parser.write(strFromU8(value)).close();
  }
  assert.match(xml, /<w:pStyle w:val="Title"\/>.*Access &amp; evidence – Étude/s);
  assert.match(xml, /<w:pStyle w:val="Heading2"\/>.*Local context/s);
  assert.match(xml, /<w:b\/><w:i\/>.*Evidence &lt; policy &amp; practice/s);
  assert.match(xml, /<w:br\/>/);
  assert.match(xml, /\[Unresolved citation\]/);
  const links = [...xml.matchAll(/w:anchor="(PenPalRef\d+)"/g)].map((result) => result[1]);
  const destinations = [...xml.matchAll(/w:name="(PenPalRef\d+)"/g)].map((result) => result[1]);
  assert.deepEqual(links.sort(), destinations.sort());
  assert.ok(xml.indexOf("References") < xml.lastIndexOf("Rural finance study") && xml.lastIndexOf("Rural finance study") < xml.indexOf("Appendices"));
  assert.match(strFromU8(entries["word/footer1.xml"]), /w:instr="PAGE"/);
  assert.match(strFromU8(entries["docProps/core.xml"]), /<cp:revision>4<\/cp:revision>/);
  assert.doesNotMatch(xml, /This citation no longer points/);
  assert.match(formatExportWarnings(exported), /Source missing/);
  assert.match(formatExportWarnings(exported), /User-supplied reference/);
  const recovered = await extractManuscript(bytes, "docx");
  assert.equal(recovered.state, "ready");
  assert.match(JSON.stringify(recovered.sections), /Example, 2024/);
});

test("each pathway exports the selected saved revision's outline and citation style", () => {
  for (const pathway of pathwayIds) {
    for (const mode of ["proposal", "completed"] as const) {
      const input = { ...project, pathway, mode };
      const document = startManuscript(pathway, mode);
      const paragraph = document.content.findIndex((block) => block.type === "paragraph");
      document.content[paragraph] = { type: "paragraph", content: [{ type: "citation", attrs: { sourceId: verifiedId } }] };
      const stored = { ...revision, document, version: 0, citation_style: "harvard1" as const };
      const manuscript = prepareManuscriptExport(input, stored, normalizeManuscript(document, input), [verified]);
      assert.deepEqual(manuscript.outline.map(({ title }) => title), document.content.flatMap((block) =>
        block.type === "sectionHeading" ? [block.attrs.title] : []));
      assert.equal(manuscript.referenceCount, 1);
      assert.equal(manuscript.style, "harvard1");
      const firstEntry = manuscript.blocks.findIndex((block) => block.kind === "reference");
      const previous = manuscript.blocks[firstEntry - 1];
      assert.ok(previous?.kind === "heading" && previous.runs[0].text === "References",
        "An empty template paragraph must not separate the heading from the first reference");
      const xml = strFromU8(unzipSync(renderManuscriptDocx(manuscript))["word/document.xml"]);
      assert.match(xml, /Example, 2024/);
      assert.match(xml, /Available at: https:\/\/doi.org\/10.1234\/example/);
    }
  }
});

test("an authored references paragraph stays before the generated bibliography", () => {
  const document = structuredClone(draft);
  const index = document.content.findIndex((block) => block.type === "sectionHeading" && block.attrs.id === "references");
  const note = "References include the original project reports.";
  document.content.splice(index + 1, 0, { type: "paragraph", content: [{ type: "text", text: note }] });
  const manuscript = prepareManuscriptExport(project, { ...revision, document }, normalizeManuscript(document, project), [verified]);
  const first = manuscript.blocks.findIndex((block) => block.kind === "reference");
  assert.deepEqual(manuscript.blocks[first - 1], { kind: "body", runs: [{ text: note, bold: undefined, italic: undefined }] });
});

test("legacy unsupported content stays visible with a separate warning", () => {
  const malformed = { ...draft, content: [...draft.content, { type: "legacyTable",
    content: [{ type: "row", content: [{ type: "text", text: "Retain this cell\u0000" }] }] }] };
  const normalized = normalizeManuscript(malformed, project);
  assert.equal(normalized.recovered, true);
  const exported = prepareManuscriptExport(project, revision, normalized, [verified, manual]);
  const xml = strFromU8(unzipSync(renderManuscriptDocx(exported))["word/document.xml"]);
  assert.match(xml, /Retain this cell\uFFFD/);
  assert.equal(exported.warnings[0].title, "Unsupported formatting");
  assert.ok(exported.warnings.some(({ title }) => title === "Characters replaced"));
});

test("a critical finding blocks readiness after acknowledgement while draft export and its report remain available", () => {
  const critical: ReviewFinding = { key: "citation-1", category: "citations", severity: "critical", title: "Source missing",
    rationale: "The source is missing.", fix: "Restore the source.", location: { section: { id: "context", title: "Local context" }, paragraph: 1 } };
  const review: ReviewReport = { version: revision.version, profileVersion: 1, limited: false, findings: [critical],
    decisions: [{ finding_key: critical.key, state: "acknowledged", note: "Fix later", version: 1, updated_at: date }] };
  const exported = prepareManuscriptExport(project, revision, normalizeManuscript(draft, project), [verified, manual]);
  const readiness = assessExportReadiness(revision.version, review, exported.warnings, true);
  assert.equal(readiness.eligible, false);
  assert.equal(readiness.checks.find(({ label }) => label === "Critical findings")?.passed, false);
  assert.match(formatReadinessReport(exported, readiness, true), /Revision 4 · Saved .* · Draft/);
  assert.match(formatReadinessReport(exported, readiness, false), /Source missing · Citation risk · acknowledged · Local context · Paragraph 1/);
  assert.ok(unzipSync(renderManuscriptDocx(exported))["word/document.xml"]);
});

test("export previews prioritize required checks without sharing private review details or stale targets", () => {
  const finding: ReviewFinding = { key: "PrivateKey", category: "evidence", severity: "critical",
    title: "PrivateTitle", rationale: "PrivateRationale", fix: "PrivateFix",
    location: { section: { id: "methods", title: "PrivateSection" }, paragraph: 2, excerpt: "PrivateExcerpt" },
    source: { id: verifiedId, title: "PrivateSource" } };
  const check = (from: number) => ({ ...finding, key: "check-" + from, reassessment: true,
    reassessmentSpan: { from, to: from + 10 } });
  const major: ReviewFinding = { ...finding, key: "major", severity: "major" };
  const review: ReviewReport = { version: 3, profileVersion: 2, limited: false,
    findings: [{ ...major, key: "handled" }, major, { ...finding, reportedResult: { ordinal: 4, page: 1 } },
      check(30), check(5), { ...major, severity: "suggestion", key: "advice" }],
    decisions: ["handled", "check-5"].map(finding_key => ({
      finding_key, state: "acknowledged", note: "PrivateNote", version: 1, updated_at: date,
    })) };
  const before = JSON.stringify(review);
  const blockers = previewBlockers(3, 3, review);
  assert.equal(blockers.current, true);
  assert.equal(blockers.total, 4);
  assert.equal(blockers.items.length, 3);
  assert.doesNotMatch(JSON.stringify(blockers), /Private/);
  assert.deepEqual(blockers.items.map(item => item.recheck), [
    "3.2." + verifiedId + ".5.15", "3.2." + verifiedId + ".30.40", undefined,
  ]);
  assert.deepEqual(blockers.items[2].reportedResult, { ordinal: 4, page: 1 });
  assert.ok(blockers.items.every(item => !item.target));
  assert.equal(JSON.stringify(review), before);
  const historical = previewBlockers(3, 4, review);
  assert.equal(historical.current, false);
  assert.equal(historical.total, 4);
  assert.ok(historical.items.every(item => !item.recheck));
  assert.doesNotMatch(JSON.stringify(historical), /Private|recheck/);
  assert.equal(previewBlockers(4, 4, review).total, 0);
  assert.equal(previewBlockers(3, 3, null).total, 0);
  assert.equal(previewBlockers(3, 3, { ...review, findings: [review.findings[0]] }).total, 0);
});

test("export links follow the exact current blocker across reordering and expire on changed revisions or decisions", () => {
  const issue: ReviewFinding = { key: "PrivateKey", title: "PrivateTitle", category: "argument", severity: "major",
    location: { section: null, paragraph: 3 }, rationale: "PrivateReason", fix: "PrivateFix" };
  const critical = { ...issue, key: "PrivateCritical", severity: "critical" as const };
  const report: ReviewReport = { version: 0, profileVersion: 4, limited: false,
    findings: [issue, { ...issue, key: "PrivateSecond" }, critical], decisions: [] };
  const preview = previewBlockers(0, 0, report);
  assert.doesNotMatch(JSON.stringify(preview), /Private/);
  const [first, second, third] = preview.items.map(item => item.target);
  assert.ok(first && second && third);
  assert.match(first, /^export-finding-[a-f0-9]{32}$/);
  const reordered = exportFindingTargets({ ...report, findings: report.findings.toReversed() });
  assert.deepEqual([reordered[first], reordered[second], reordered[third]], [0, 2, 1]);
  assert.equal(exportFindingTargets({ ...report, version: 1 })[first], undefined);
  assert.equal(exportFindingTargets({ ...report, profileVersion: 5 })[second], undefined);
  assert.equal(exportFindingTargets({ ...report, findings: [critical] })[second], undefined);
  assert.ok(previewBlockers(0, 1, report).items.every(item => !item.target));
  const after = exportFindingTargets({ ...report, decisions: [issue, critical].map(({ key }) =>
    ({ finding_key: key, state: "acknowledged", note: "PrivateNote", version: 1, updated_at: date })) });
  assert.equal(after[first], 2);
  assert.equal(after[second], undefined);
  assert.equal(after[third], 1);
});

test("readiness is revision-bound and calls for confirmation only after complete checks", () => {
  const major: ReviewFinding = { key: "methods-1", category: "methods", severity: "major", title: "Check earlier wording",
    rationale: "The terms may differ.", fix: "Compare the two sections." };
  const clean: ReviewReport = { version: revision.version, profileVersion: 2, limited: false, findings: [], decisions: [] };
  const exported = prepareManuscriptExport(project, revision, normalizeManuscript(draft, project), []);
  assert.equal(assessExportReadiness(revision.version, null, [], true).eligible, false);
  assert.equal(assessExportReadiness(revision.version - 1, clean, [], true).eligible, false);
  assert.equal(assessExportReadiness(revision.version, { ...clean, limited: true }, [], true).eligible, false);
  assert.equal(assessExportReadiness(revision.version, clean, [], false).eligible, false);
  assert.equal(assessExportReadiness(revision.version, { ...clean, findings: [major] }, [], true).eligible, false);
  assert.equal(assessExportReadiness(revision.version, clean, [{ title: "Unsupported formatting", message: "Review the document.", severity: "attention" }], true).eligible, false);
  const reviewed = { ...clean, findings: [major], decisions: [{ finding_key: major.key, state: "resolved" as const, note: "", version: 1, updated_at: date }] };
  const readiness = assessExportReadiness(revision.version, reviewed, [], true);
  assert.equal(readiness.eligible, true);
  assert.match(formatReadinessReport(exported, readiness, false), /Revision 4 · Saved .* · Draft/);
  assert.match(formatReadinessReport(exported, readiness, true), /Revision 4 · Saved .* · Verified ready/);
});

test("PDF and editable DOCX share the selected revision, page size, citations, and optional content", async () => {
  const document: Draft = { type: "doc", content: [...draft.content, { type: "paragraph", content: [
    { type: "text", text: "Échantillon · Àjọṣepọ̀ · Μελέτη · Данные" },
  ] }] };
  const saved = { ...revision, document };
  const settings = { ...defaultExportSettings, pageSize: "letter" as const, authorLine: "Ada Example",
    aiStatement: "Etta helped organise the literature review. The author checked the citations.", evidenceAudit: true };
  const review: ReviewReport = { version: saved.version, profileVersion: 1, decisions: [], limited: false, findings: [{
    key: "claim-1", category: "evidence", severity: "critical", title: "Claim needs support",
    location: { section: { id: "context", title: "Local context" }, paragraph: 1, excerpt: "PrivateExcerpt" },
    source: { id: verifiedId, title: verified.title }, rationale: "PrivateReviewerNote", fix: "Check the population.",
    claim: { id: "PrivateClaimId", ordinal: 1, review_version: 1, source_id: verifiedId, span_start: 0, span_end: 8,
      text_id: "PrivateTextId", passage_no: 3, evidence_access: "excerpt" },
  }] };
  const build = (report: ReviewReport) =>
    prepareManuscriptExport(project, saved, normalizeManuscript(document, project), [verified, manual], [], settings, report);
  const manuscript = build(review);
  const otherRevision = JSON.stringify(build({ ...review, version: saved.version - 1 }).blocks);
  assert.match(otherRevision, /Review findings were unavailable/);
  assert.doesNotMatch(otherRevision, /Claim needs support/);
  assert.doesNotMatch(JSON.stringify(manuscript), /PrivateReviewerNote|PrivateExcerpt|PrivateClaimId|PrivateTextId/);
  assert.equal(pdfFontWarning(manuscript), undefined);
  assert.equal(exportFilename(manuscript.filename, "pdf"), "Access & evidence – Étude - revision 4.pdf");
  const pdf = await getDocumentProxy(new Uint8Array(await renderManuscriptPdf(manuscript)));
  try {
    const text = (await extractText(pdf, { mergePages: true })).text;
    const entry = await pdf.getMetadata();
    const page = await pdf.getPage(1);
    assert.deepEqual(page.view.slice(2), [612, 792]);
    assert.match(JSON.stringify(entry.info), /Revision 4/);
    const links = (await page.getAnnotations()).filter((annotation) => annotation.subtype === "Link");
    assert.deepEqual(links.map((link) => link.dest).sort(), ["PenPalRef1", "PenPalRef2"],
      "Only the two resolved citations should create links, including when prose follows a citation");
    for (const link of links) assert.ok(await pdf.getDestination(link.dest));
    const docx = unzipSync(renderManuscriptDocx(manuscript));
    const xml = strFromU8(docx["word/document.xml"]);
    for (const output of [text, xml]) {
      assert.doesNotMatch(output, /PrivateReviewerNote|PrivateExcerpt|PrivateClaimId|PrivateTextId/);
      for (const phrase of ["Claim needs support", "Claim check 1", "Passage 3", "Check the population."]) {
        assert.ok(output.includes(phrase), "Missing public claim context: " + phrase);
      }
    }
    for (const phrase of ["Ada Example", "Example, 2024", "AI-use statement", "The author checked the citations.", "Evidence audit",
      "Metadata and identifier", "Rural finance study", "[Unresolved citation]", "Échantillon", "Àjọṣepọ̀", "Μελέτη", "Данные"]) {
      assert.ok(text.normalize("NFC").includes(phrase.normalize("NFC")), "PDF text missing " + phrase);
      assert.ok(xml.includes(phrase), "DOCX text missing " + phrase);
    }
    assert.match(xml, /<w:pgSz w:w="12240" w:h="15840"\/>/);
    assert.match(xml, /<w:tbl>.*<w:tblHeader\/>/s);
    assert.match(strFromU8(docx["docProps/core.xml"]), /<cp:revision>4<\/cp:revision>/);
    assert.match(text, /Revision 4 · Page 1 of \d/);
  } finally { await pdf.loadingTask.destroy(); }
});

test("long evidence tables retain their last rows, repeat headings, and report characters missing from PDF fonts", async () => {
  const sources: SavedSource[] = Array.from({ length: 42 }, (_, index) => ({ ...verified,
    id: `b42538a7-9156-4b4a-90b3-${String(index).padStart(12, "0")}`,
    title: `Field study ${String(index + 1).padStart(2, "0")} on access to rural financial institutions`,
  }));
  const document: Draft = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Research notes 研究" },
    ...sources.map(({ id }) => ({ type: "citation" as const, attrs: { sourceId: id } }))] }] };
  const manuscript = prepareManuscriptExport(project, { ...revision, document }, normalizeManuscript(document, project), sources,
    [], { ...defaultExportSettings, evidenceAudit: true });
  assert.equal(pdfFontWarning(manuscript)?.title, "PDF font coverage");
  const pdf = await getDocumentProxy(new Uint8Array(await renderManuscriptPdf(manuscript)));
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    const auditPages = text.filter((page) => page.includes("Cited source"));
    assert.ok(auditPages.length > 1);
    assert.match(auditPages.at(-1)!, /Field study 42/);
    assert.equal(auditPages.join(" ").match(/Verified\s+2026-12-04/g)?.length, sources.length);
    assert.match(text[0], /Research notes \[U\+7814\]\[U\+7A76\]/);
    assert.match(strFromU8(unzipSync(renderManuscriptDocx(manuscript))["word/document.xml"]), /Research notes 研究/);
  } finally { await pdf.loadingTask.destroy(); }
});

test("manuscript tables remain between saved paragraphs and round-trip through editable DOCX and PDF", async () => {
  const table = { type: "manuscriptTable" as const, attrs: { caption: "Responses by district", firstRowHeader: true,
    rows: [["District", "Sample"], ["North bank", "38"], ["South ridge", "42"]] } };
  const following = { type: "paragraph" as const, content: [{ type: "text" as const, text: "The rural sample combined both districts." }] };
  const document: Draft = { ...draft, content: [...draft.content.slice(0, 3), table, following, ...draft.content.slice(3)] };
  assert.equal(draftSchema.safeParse(document).success, true);
  assert.equal(draftSchema.safeParse({ type: "doc", content: [{ ...table, attrs: { ...table.attrs, rows: [["A", "B"], ["C"]] } }] }).success, false);
  assert.deepEqual(citedSourceIds(document), citedSourceIds(draft));
  assert.equal(readWritingSelection(document, { paragraph: 1, from: 0, to: 16 })?.original, "The rural sample");
  assert.equal(findDraftSections(document, "South ridge")[0].title, "Local context");
  const manuscript = prepareManuscriptExport(project, { ...revision, document }, normalizeManuscript(document, project), [verified, manual]);
  const parsed = await extractManuscript(renderManuscriptDocx(manuscript), "docx");
  assert.equal(parsed.state, "ready");
  const exported = parsed.sections.find(({ heading }) => heading === "Local context");
  assert.deepEqual(exported?.tables, [{ afterParagraphs: 1, table: table.attrs }]);
  const pdf = await getDocumentProxy(new Uint8Array(await renderManuscriptPdf(manuscript)));
  try {
    const { text } = await extractText(pdf, { mergePages: true });
    assert.match(text, /Responses by district.*North bank.*38.*South ridge.*42.*The rural sample/s);
  } finally { await pdf.loadingTask.destroy(); }
});
