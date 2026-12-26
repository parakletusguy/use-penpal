import { readFileSync } from "node:fs";
import { join } from "node:path";
import { create } from "fontkit";
import PDFDocument from "pdfkit";
import { exportPageSizes } from "./export-settings.ts";
import { exportTableWidths, type ExportRun, type ExportTable, type ManuscriptExport } from "./manuscript-export.ts";

const fontNames = ["Regular", "Bold", "Italic", "BoldItalic"] as const;
type FontName = typeof fontNames[number];
const pageMargin = 72;
const sizes = { title: 22, heading: 16, subheading: 13, body: 11, reference: 10.5 };

function loadFonts() {
  return new Map(fontNames.map((name) => {
    const bytes = readFileSync(join(process.cwd(), "assets/manuscript-fonts", `NotoSerif-${name}.ttf`));
    const font = create(bytes);
    if (!("hasGlyphForCodePoint" in font)) throw new Error("Expected a single manuscript font.");
    return [name, { bytes, font }] as const;
  }));
}

let loadedFonts: ReturnType<typeof loadFonts> | undefined;
const fonts = () => loadedFonts ??= loadFonts();
const fontFor = (run: ExportRun, heading: boolean): FontName => {
  if (run.bold || heading) return run.italic ? "BoldItalic" : "Bold";
  return run.italic ? "Italic" : "Regular";
};

function pdfText(value: string, name: FontName, missing?: Set<number>) {
  const font = fonts().get(name)!.font;
  return value.normalize("NFC").replace(/[^\u0009\u000A\u000D\u0020-\u007E]/gu, (character) => {
    const code = character.codePointAt(0)!;
    if (font.hasGlyphForCodePoint(code)) return character;
    missing?.add(code);
    return `[U+${code.toString(16).toUpperCase().padStart(4, "0")}]`;
  }).replace(/\r\n?/gu, "\n").replaceAll("\t", "    ");
}

// Share the endnotes with the font check so missing glyphs are reported before download.
function* pdfBlocks({ blocks }: ManuscriptExport): Generator<ManuscriptExport["blocks"][number]> {
  yield* blocks;
  let startedNotes = false;
  for (const block of blocks) {
    if (block.kind !== "body") continue;
    for (const { footnote } of block.runs) {
      if (!footnote) continue;
      if (!startedNotes) {
        yield { kind: "heading", runs: [{ text: "Notes" }] };
        startedNotes = true;
      }
      yield { kind: "body", runs: [{ text: "[" + footnote.number + "] " + footnote.note }] };
    }
  }
}

export function pdfFontWarning(manuscript: ManuscriptExport) {
  const missing = new Set<number>();
  for (const block of pdfBlocks(manuscript)) {
    if (block.kind === "table") {
      if (block.caption) pdfText(block.caption, "Bold", missing);
      for (const header of block.headers) pdfText(header, "Bold", missing);
      for (const row of block.rows) for (const cell of row) pdfText(cell, "Regular", missing);
    } else {
      const heading = block.kind === "title" || block.kind === "heading" || block.kind === "subheading";
      for (const run of block.runs) pdfText(run.text, fontFor(run, heading), missing);
    }
  }
  return missing.size ? { title: "PDF font coverage", severity: "attention" as const,
    message: "The PDF shows Unicode code points for characters outside its embedded fonts. The editable DOCX retains the original text." } : undefined;
}

function renderTable(doc: PDFKit.PDFDocument, table: ExportTable) {
  const width = doc.page.width - 2 * pageMargin;
  const widths = exportTableWidths(table, width);
  const padding = 6;
  const fontSize = 9.5;
  const lineGap = 2;
  let head = table.headers.map((value) => pdfText(value, "Bold"));
  const bottom = () => doc.page.height - pageMargin;
  function measure(cells: string[], font: FontName) {
    doc.font(font).fontSize(fontSize);
    return Math.ceil(Math.max(...cells.map((cell, index) => doc.heightOfString(cell, {
      width: widths[index] - 2 * padding, lineGap,
    })))) + 2 * padding + 2;
  }
  function draw(cells: string[], height: number, header = false, bar?: number) {
    const top = doc.y;
    let x = pageMargin;
    if (header) doc.rect(x, top, width, height).fill("#EDF4F1");
    doc.fillColor("#202824").font(header ? "Bold" : "Regular").fontSize(fontSize);
    cells.forEach((cell, index) => {
      doc.text(cell, x + padding, top + padding, { width: widths[index] - 2 * padding, lineGap });
      x += widths[index];
    });
    if (bar) {
      doc.rect(pageMargin + widths[0] + padding, top + height - padding - 6, (widths[1] - 2 * padding) * bar, 6).fill("#006B68");
    }
    doc.moveTo(pageMargin, top + height).lineTo(pageMargin + width, top + height).lineWidth(0.5).stroke("#C9D5D0");
    doc.x = pageMargin;
    doc.y = top + height;
  }
  let headHeight = head.length ? measure(head, "Bold") : 0;
  const longHeaders = headHeight > (bottom() - pageMargin) / 3 ? head : null;
  if (longHeaders) {
    head = longHeaders.map((_, index) => `Column ${index + 1}`);
    headHeight = measure(head, "Bold");
  }
  const caption = table.caption ? pdfText(table.caption, "Bold") : "";
  if (caption) {
    doc.font("Bold").fontSize(11).fillColor("#202824");
    const captionHeight = doc.heightOfString(caption, { width, lineGap });
    const firstRow = table.rows[0]?.map((value) => pdfText(value, "Regular"));
    const rowHeight = firstRow ? (table.bars ? measure(firstRow, "Regular") + 10 : Math.min(measure(firstRow, "Regular"), 54)) : 0;
    if (doc.y + captionHeight + headHeight + rowHeight + 4 > bottom()) doc.addPage();
    doc.font("Bold").fontSize(11).text(caption, { width, lineGap });
    doc.y += 4;
  }
  if (longHeaders) {
    longHeaders.forEach((value, index) => {
      doc.x = pageMargin;
      doc.font("Bold").fontSize(fontSize).fillColor("#202824").text(head[index], { width, lineGap });
      doc.font("Regular").text(value, { width, lineGap }).moveDown(0.3);
    });
  }
  let needsHeader = Boolean(headHeight);
  if (!table.rows.length && headHeight) {
    if (doc.y + headHeight > bottom()) doc.addPage();
    draw(head, headHeight, true);
  }
  for (const [index, row] of table.rows.entries()) {
    const bar = table.bars?.[index];
    const values = row.map((value) => pdfText(value, "Regular"));
    const height = measure(values, "Regular") + (bar === undefined ? 0 : 10);
    if (height + headHeight > bottom() - pageMargin) {
      // Reflow a row with unusually long metadata as labelled paragraphs.
      for (const [index, value] of values.entries()) {
        doc.x = pageMargin;
        doc.font("Bold").fontSize(fontSize).fillColor("#202824").text(head[index] || `Column ${index + 1}`, { width, lineGap });
        doc.font("Regular").text(value, { width, lineGap }).moveDown(0.3);
      }
      needsHeader = Boolean(headHeight);
      continue;
    }
    if (doc.y + height + (needsHeader ? headHeight : 0) > bottom()) {
      doc.addPage();
      needsHeader = Boolean(headHeight);
    }
    if (needsHeader) draw(head, headHeight, true);
    draw(values, height, false, bar);
    needsHeader = false;
  }
  doc.y += 10;
}

export async function renderManuscriptPdf(manuscript: ManuscriptExport) {
  const date = new Date(manuscript.savedAt);
  const doc = new PDFDocument({ size: exportPageSizes[manuscript.pageSize].pdf, margin: pageMargin, bufferPages: true,
    info: { Title: manuscript.title, Subject: `PenPal manuscript · Revision ${manuscript.version + 1}`, CreationDate: date, ModDate: date } });
  const buffers: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (data: Buffer) => buffers.push(data));
    doc.once("error", reject);
    doc.once("end", () => resolve(Buffer.concat(buffers)));
  });
  try {
    for (const [name, { bytes }] of fonts()) doc.registerFont(name, bytes);
    for (const block of pdfBlocks(manuscript)) {
      doc.x = pageMargin;
      let width = doc.page.width - 2 * pageMargin;
      if (block.kind === "table") {
        renderTable(doc, block);
        continue;
      }
      const heading = block.kind === "title" || block.kind === "heading" || block.kind === "subheading";
      const runs = block.runs.filter(({ text }) => text.length > 0);
      const size = sizes[block.kind];
      if (heading) {
        doc.font("Bold").fontSize(size);
        const lines = doc.heightOfString(runs.map((run) => pdfText(run.text, "Bold")).join(""), { width, lineGap: 3 });
        if (doc.y > pageMargin && doc.y + lines + 30 > doc.page.height - pageMargin) doc.addPage();
      }
      if (block.list) {
        const indent = 36;
        doc.font("Regular").fontSize(size).fillColor("#202824");
        if (doc.y + doc.currentLineHeight(true) + 4 > doc.page.height - pageMargin) doc.addPage();
        const top = doc.y;
        const marker = pdfText(block.list.label, "Regular");
        doc.text(marker, pageMargin + indent - 7 - doc.widthOfString(marker), top, { lineBreak: false });
        doc.x = pageMargin + indent;
        doc.y = top + (runs.length ? 0 : doc.currentLineHeight(true));
        width -= indent;
      }
      if (block.bookmark) doc.addNamedDestination(block.bookmark);
      runs.forEach((run, index) => {
        const name = fontFor(run, heading);
        doc.font(name).fontSize(size).fillColor(run.reference ? "#184C48" : "#202824");
        // PDFKit inherits an undefined target across continued runs and treats "" as a link.
        // Its runtime accepts null to clear the previous citation, but the typings omit it.
        doc.text(pdfText(run.text, name), {
          width, lineGap: 3, goTo: run.reference ?? null, continued: index < runs.length - 1,
        } as PDFKit.Mixins.TextOptions);
      });
      doc.y += heading ? 9 : 6;
    }
    const pages = doc.bufferedPageRange();
    for (let offset = 0; offset < pages.count; offset++) {
      doc.switchToPage(pages.start + offset);
      const label = `Revision ${manuscript.version + 1} · Page ${offset + 1} of ${pages.count}`;
      doc.font("Regular").fontSize(9).fillColor("#42534B");
      doc.text(label, (doc.page.width - doc.widthOfString(label)) / 2, doc.page.height - 44, { lineBreak: false });
    }
    doc.end();
  } catch (error) {
    doc.destroy(error instanceof Error ? error : new Error("PDF rendering failed."));
  }
  return finished;
}
