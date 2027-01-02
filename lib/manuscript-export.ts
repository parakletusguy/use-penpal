import { auditCitations, toAuditSource, type DoiCheck } from "./citation-audit.ts";
import { formatCitations } from "./citations.ts";
import { referenceOrder } from "./citation-labels.ts";
import type { ExportReadiness, previewBlockers } from "./export-readiness.ts";
import { defaultExportSettings, type ExportSettings } from "./export-settings.ts";
import { listCounter, type ListMarker } from "./list-marker.ts";
import { barRatios, manuscriptTableBlock } from "./manuscript-table.ts";
import { outlineOf, withPathwayOutline } from "./outline.ts";
import type { DraftRevision } from "./revision-model.ts";
import { reviewClaimLabel, type ReviewReport } from "./review-model.ts";
import { citedSourceIds, draftSchema, verificationLabels, type CitationStyle, type Draft, type Project, type SavedSource } from "./workflow.ts";

export type ExportRun = {
  text: string; bold?: boolean; italic?: boolean; reference?: string;
  footnote?: { number: number; note: string };
};
type TextBlock = { kind: "title" | "heading" | "subheading" | "body" | "reference"; runs: ExportRun[]; bookmark?: string; list?: ListMarker };
export type ExportTable = { kind: "table"; caption?: string; headers: string[]; rows: string[][]; bars?: readonly number[]; fractions?: readonly number[] };
type ExportBlock = TextBlock | ExportTable;
const auditColumnWidths = [0.44, 0.32, 0.24] as const;
export function exportTableWidths(table: ExportTable, width: number) {
  const columns = table.headers.length || table.rows[0]?.length || 1;
  return table.fractions?.map((fraction) => width * fraction) ?? Array.from({ length: columns }, () => width / columns);
}
export type ExportWarning = { title: string; message: string; severity: "review" | "attention" };
type ExportProject = Pick<Project, "title" | "pathway" | "mode">;
type NormalizedManuscript = { document: Draft; recovered: boolean; recoveredFigure?: boolean };
export type ManuscriptExport = {
  title: string; version: number; savedAt: string; style: CitationStyle; filename: string;
  pageSize: ExportSettings["pageSize"];
  outline: Array<{ id: string; title: string; level: number }>;
  referenceCount: number; warnings: ExportWarning[]; blocks: ExportBlock[];
};
export type ManuscriptExportPreview = Omit<ManuscriptExport, "blocks"> & {
  fingerprint: string; pdfAvailable: boolean;
  readiness: Omit<ExportReadiness, "findings"> & { blockers: ReturnType<typeof previewBlockers> };
  tableCount?: number; figureCount?: number; footnoteCount?: number;
};

const invalidXml = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
export const exportableText = (value: string) => value.replace(invalidXml, "\uFFFD");

function blockObject(input: unknown): Record<string, unknown> | null {
  return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
}

function textOf(input: unknown, depth = 0): string {
  const node = blockObject(input);
  if (!node || depth > 12) return "";
  if (typeof node.text === "string") return node.text;
  if (node.type === "hardBreak") return "\n";
  return Array.isArray(node.content) ? node.content.map((child) => textOf(child, depth + 1)).join(" ") : "";
}

export function normalizeManuscript(document: unknown, project: ExportProject): NormalizedManuscript {
  const parsed = draftSchema.safeParse(document);
  if (parsed.success) return { document: withPathwayOutline(parsed.data, project.pathway, project.mode), recovered: false };
  const input = blockObject(document);
  if (!input || !Array.isArray(input.content) || !input.content.length) return {
    document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "[Manuscript content unavailable]" }] }] },
    recovered: true,
  };
  // Preserve known block and inline types even when adjacent nodes use an older format.
  const content: Draft["content"] = [];
  let recoveredFigure = false;
  for (const item of input.content) {
    const node = blockObject(item);
    const attrs = blockObject(node?.attrs);
    let table = node?.type === "manuscriptTable" ? manuscriptTableBlock.safeParse(item) : undefined;
    if (table && !table.success && attrs && "figure" in attrs) {
      // Invalid display metadata need not cost the author a valid caption and cells.
      table = manuscriptTableBlock.safeParse({ ...node, attrs: { ...attrs, figure: undefined } });
      if (table.success) recoveredFigure = true;
    }
    if (table?.success) {
      content.push(table.data);
    } else if (node?.type === "sectionHeading" && typeof attrs?.id === "string" && typeof attrs.title === "string") {
      content.push({ type: "sectionHeading", attrs: { id: attrs.id, title: attrs.title, level: attrs.level === 2 ? 2 : 1 } });
    } else if (node?.type === "paragraph" && Array.isArray(node.content)) {
      const rebuilt = node.content.flatMap((inline): NonNullable<Extract<Draft["content"][number], { type: "paragraph" }>["content"]> => {
        const original = draftSchema.safeParse({ type: "doc", content: [{ type: "paragraph", content: [inline] }] });
        const paragraph = original.success ? original.data.content[0] : null;
        if (paragraph?.type === "paragraph") return paragraph.content ?? [];
        const text = textOf(inline);
        return [{ type: "text", text: text || "[Unsupported inline content]" }];
      });
      const listKind = attrs?.listKind;
      content.push({ type: "paragraph", ...(rebuilt.length && { content: rebuilt }),
        ...(listKind === "number" || listKind === "bullet" ? { attrs: { listKind } } : {}) });
    } else {
      const text = textOf(node);
      content.push(node?.type === "paragraph" && node.content === undefined ? { type: "paragraph" }
        : { type: "paragraph", content: [{ type: "text", text: text || "[Unsupported content]" }] });
    }
  }
  return { document: withPathwayOutline({ type: "doc", content }, project.pathway, project.mode), recovered: true,
    ...(recoveredFigure && { recoveredFigure }) };
}

function filenameFor(title: string, version: number) {
  const stem = Array.from(exportableText(title).replace(/[<>:"/\\|?*\p{Cc}]/gu, " ")
    .trim().replace(/\s+/g, " ").replace(/^[ .]+|[ .]+$/g, "")).slice(0, 65).join("");
  return (stem || "PenPal manuscript") + " - revision " + (version + 1) + ".docx";
}

export function prepareManuscriptExport(project: ExportProject, revision: DraftRevision,
  normalized: NormalizedManuscript, sources: SavedSource[], checks: DoiCheck[] = [],
  settings: ExportSettings = defaultExportSettings, review?: ReviewReport | null): ManuscriptExport {
  const { document, recovered } = normalized;
  const cited = new Set(citedSourceIds(document));
  const used = sources.filter(({ id }) => cited.has(id));
  const warnings: ExportWarning[] = [];
  if (recovered) warnings.push({ title: "Unsupported formatting", severity: "attention",
    message: normalized.recoveredFigure
      ? "Some figure settings could not be restored. The captions and values appear in tables. Check the manuscript for other formatting changes."
      : "Unsupported elements were exported as plain text or marked in the manuscript. Review the affected content in Word." });
  for (const issue of auditCitations(document, used.map(toAuditSource), checks)) {
    const details = [issue.location ? "Paragraph " + (issue.location.paragraph + 1) : "", issue.source?.title, issue.other?.title].filter(Boolean);
    warnings.push({
      title: issue.title, severity: issue.severity === "needs-source" ? "attention" : "review",
      message: (details.length ? details.join(" · ") + ". " : "") + issue.detail + " " + issue.fix,
    });
  }
  const references = formatCitations(used, revision.citation_style, (source) => {
    warnings.push({ title: "Reference could not be formatted", severity: "attention",
      message: source.title + ". Review the saved source before sharing the manuscript." });
  }).sort(referenceOrder);
  const referenceLookup = new Map(references.map((reference, index) => [reference.id, { ...reference, bookmark: "PenPalRef" + (index + 1) }]));
  for (const reference of references) if (reference.status === "user-supplied") {
    warnings.push({ title: "User-supplied reference", severity: "review", message: reference.title + ". Confirm the bibliographic details." });
  }
  const labels = new Map(used.map((source) => [source.id, source.title]));
  let replacedCharacters = false;
  function text(value: string) {
    const sanitized = exportableText(value);
    if (sanitized !== value) replacedCharacters = true;
    return sanitized;
  }
  const title = text(project.title);
  const blocks: ExportBlock[] = [{ kind: "title", runs: [{ text: title }] }];
  if (settings.authorLine) blocks.push({ kind: "body", runs: [{ text: text(settings.authorLine), italic: true }] });
  const outline = outlineOf(document).map(({ id, title, level }) => ({ id, title: text(title), level }));
  const referenceSection = document.content.findIndex((block) => block.type === "sectionHeading" && block.attrs.id === "references");
  const nextSection = referenceSection < 0 ? -1 : document.content.findIndex((block, index) =>
    index > referenceSection && block.type === "sectionHeading" && block.attrs.level === 1);
  // Replace only the lone empty paragraph that the editor gives the references section.
  // Keeping it in Word can strand the heading on the previous page.
  const sectionEnd = nextSection < 0 ? document.content.length : nextSection;
  const replacePlaceholder = references.length > 0 && referenceSection >= 0 && sectionEnd === referenceSection + 2;
  const appendReferences = () => {
    if (referenceSection < 0 && references.length) blocks.push({ kind: "heading", runs: [{ text: "Cited references" }] });
    for (const reference of referenceLookup.values()) {
      blocks.push({ kind: "reference", bookmark: reference.bookmark, runs: [{ text: text(reference.bibliography) }] });
    }
  };
  const nextMarker = listCounter();
  let footnoteNumber = 0;
  document.content.forEach((block, index) => {
    const list = nextMarker(block.type === "paragraph" ? block.attrs?.listKind : undefined);
    if (index === nextSection) appendReferences();
    if (replacePlaceholder && index === referenceSection + 1 && block.type === "paragraph" && !list && !block.content?.length) return;
    if (block.type === "sectionHeading") {
      blocks.push({ kind: block.attrs.level === 1 ? "heading" : "subheading", runs: [{ text: text(block.attrs.title) }] });
    } else if (block.type === "manuscriptTable") {
      const { caption, firstRowHeader, rows } = block.attrs;
      const values = rows.map((row) => row.map(text));
      const bars = barRatios(block.attrs);
      blocks.push({ kind: "table", caption: text(caption), headers: firstRowHeader ? values[0] : [],
        rows: firstRowHeader ? values.slice(1) : values, ...(bars ? { bars } : {}) });
    } else {
      const runs: ExportRun[] = (block.content ?? []).map((node) => {
        if (node.type === "hardBreak") return { text: "\n", bold: node.marks?.some(({ type }) => type === "bold"),
          italic: node.marks?.some(({ type }) => type === "italic") };
        if (node.type === "text") return { text: text(node.text), bold: node.marks?.some(({ type }) => type === "bold"),
          italic: node.marks?.some(({ type }) => type === "italic") };
        if (node.type === "footnote") {
          const number = ++footnoteNumber;
          return { text: "[" + number + "]", footnote: { number, note: text(node.attrs.note) } };
        }
        const formatted = referenceLookup.get(node.attrs.sourceId);
        const label = labels.get(node.attrs.sourceId);
        return formatted ? { text: text(formatted.inline), reference: formatted.bookmark }
          : { text: label ? "[Unresolved citation · " + text(label) + "]" : "[Unresolved citation]" };
      });
      blocks.push({ kind: "body", runs, ...(list && { list }) });
    }
  });
  if (nextSection === -1) appendReferences();
  if (settings.aiStatement) {
    outline.push({ id: "export-ai-use", title: "AI-use statement", level: 1 });
    blocks.push({ kind: "heading", runs: [{ text: "AI-use statement" }] },
      { kind: "body", runs: [{ text: text(settings.aiStatement) }] });
  }
  if (settings.evidenceAudit) {
    outline.push({ id: "export-evidence-audit", title: "Evidence audit", level: 1 });
    blocks.push({ kind: "heading", runs: [{ text: "Evidence audit" }] }, { kind: "body", runs: [{
      text: `Revision ${revision.version + 1}. This appendix records cited source metadata and manuscript review findings.`,
    }] });
    if (used.length) blocks.push({ kind: "table", fractions: auditColumnWidths, headers: ["Cited source", "Metadata and identifier", "Recorded dates"], rows: used.map((source) => [
      text([source.title, source.year].filter(Boolean).join(" · ")),
      text([source.provider === "manual" ? "User-supplied" : verificationLabels[source.verification], source.doi ?? source.workId].filter(Boolean).join("\n")),
      text([source.retrievedAt && "Retrieved " + source.retrievedAt.slice(0, 10), source.verifiedAt && "Verified " + source.verifiedAt.slice(0, 10)].filter(Boolean).join("\n")),
    ]) });
    else blocks.push({ kind: "body", runs: [{ text: "No saved sources are linked in this revision." }] });
    const matching = review?.version === revision.version ? review : null;
    const findings = matching?.findings.filter(({ category }) => category === "citations" || category === "evidence");
    if (findings?.length) {
      blocks.push({ kind: "subheading", runs: [{ text: "Citation and evidence findings" }] });
      for (const finding of findings) {
        const where = [finding.location?.section?.title, finding.location?.paragraph && `Paragraph ${finding.location.paragraph}`].filter(Boolean).join(" · ");
        // Claim rationales may contain private reviewer notes. Only share the
        // locator, evidence access, cited source and suggested correction.
        const detail = finding.claim
          ? [reviewClaimLabel(finding.claim), finding.source?.title].filter(Boolean).join(" · ") + "\n"
          : finding.rationale + " ";
        blocks.push({ kind: "body", runs: [{ text: text(finding.title + (where ? " · " + where : "")), bold: true },
          { text: text("\n" + detail + finding.fix) }] });
      }
    } else blocks.push({ kind: "body", runs: [{ text: matching ? "No citation or evidence findings were recorded by these checks."
      : "Review findings were unavailable for this export." }] });
    if (matching?.limited) blocks.push({ kind: "body", runs: [{ text: "The review reached a limit or encountered unsupported text." }] });
  }
  if (replacedCharacters) warnings.push({ title: "Characters replaced", severity: "attention",
    message: "Some characters that the export formats cannot store were replaced with the replacement symbol." });
  return {
    title, version: revision.version, savedAt: revision.created_at, style: revision.citation_style,
    filename: filenameFor(title, revision.version), pageSize: settings.pageSize, outline,
    referenceCount: references.length, warnings, blocks,
  };
}

export function formatExportWarnings(manuscript: ManuscriptExport) {
  return [
    manuscript.title, "Draft export · Revision " + (manuscript.version + 1), "",
    ...(manuscript.warnings.length ? manuscript.warnings.map(({ title, message, severity }) =>
      (severity === "attention" ? "Needs attention · " : "Review · ") + title + "\n" + message + "\n")
      : ["No citation or formatting warnings were detected for this export."]),
  ].join("\r\n");
}
