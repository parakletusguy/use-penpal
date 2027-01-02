import { unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import type { ListKind } from "./list-marker.ts";
import { readWordFootnotes } from "./word-footnotes.ts";
import { readWordNumbering, wordNamespaces } from "./word-numbering.ts";
import { manuscriptTableAttrs, tableMaxCaptionLength, tableMaxColumns, tablePlainText, type ManuscriptTableAttrs } from "./manuscript-table.ts";
import { importedInlineContent, manuscriptMaxCharacters, manuscriptMaxParagraphs, manuscriptMaxSections,
  type ImportExtraction, type ImportedSection, type ManuscriptFormat } from "./manuscript-import.ts";

type TextBlock = { text: string; footnotes?: { offset: number; note: string }[]; heading?: boolean; caption?: boolean; listKind?: ListKind };
type ExtractedBlock = TextBlock | { table: ManuscriptTableAttrs };
const maxDocumentXml = 2 * 1024 * 1024;
const maxPdfPages = 60;
const unsupportedWordContent = new Map([
  ["drawing", "Figures and embedded objects"], ["pict", "Figures and embedded objects"], ["object", "Figures and embedded objects"],
  ["footnoteReference", "Unsupported footnotes and their markers"], ["endnoteReference", "Endnotes and their markers"],
]);
const standardHeadings = /^(?:abstract|introduction|background|literature review|research design|methodology|methods|results|findings|discussion|conclusions?|recommendations|references|bibliography|appendices)$/i;
const cleanCharacters = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
const clean = (text: string) => cleanCharacters(text).trim();

export function matchesManuscriptFormat(bytes: Uint8Array, format: ManuscriptFormat) {
  if (format === "docx") return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
  if (format === "pdf") return new TextDecoder().decode(bytes.subarray(0, 8)).startsWith("%PDF-");
  try {
    return !new TextDecoder("utf-8", { fatal: true }).decode(bytes).includes("\0");
  } catch {
    return false;
  }
}

function plainBlocks(text: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let paragraph: string[] = [];
  function flush() {
    if (paragraph.length) blocks.push({ text: paragraph.join("\n") });
    paragraph = [];
  }
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = clean(line);
    if (!trimmed) { flush(); continue; }
    const marker = /^(?:#{1,6}\s+)(.{1,115})$/.exec(trimmed);
    if (marker || standardHeadings.test(trimmed) || /^chapter\s+(?:\d+|[ivxlcdm]+)(?:[.:\s–-].{0,95})?$/i.test(trimmed)) {
      flush();
      blocks.push({ text: marker ? marker[1] : trimmed, heading: true });
    } else paragraph.push(trimmed);
  }
  flush();
  return blocks;
}

function wordBlocks(bytes: Uint8Array): { blocks: ExtractedBlock[]; notices: string[] } {
  const path = "word/document.xml";
  const numberingPath = "word/numbering.xml";
  const notesPath = "word/footnotes.xml";
  const archive = unzipSync(bytes, { filter: (entry) => {
    if (entry.name === notesPath) return entry.originalSize <= maxDocumentXml;
    if (entry.name !== path && entry.name !== numberingPath) return false;
    if (entry.originalSize > maxDocumentXml) throw new Error("Document XML is too large.");
    return true;
  } });
  const document = archive[path];
  if (!document || document.length > maxDocumentXml) throw new Error("No readable Word document was found.");
  const numbering = archive[numberingPath];
  if (numbering && numbering.length > maxDocumentXml) throw new Error("Word numbering is too large.");
  const kinds = readWordNumbering(numbering);
  const notes = readWordFootnotes(archive[notesPath]);
  let noteCharacters = 0;
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(document);
  const parser = new SaxesParser({ xmlns: true });
  const blocks: ExtractedBlock[] = [];
  const notices = new Set<string>();
  const omissions = new Map<string, boolean>();
  let inBody = false;
  let foundDocument = false;
  let paragraph: TextBlock | undefined;
  let numId: string | undefined;
  let level: string | undefined;
  let inNumbering = false;
  let previousNum: string | undefined;
  const seenNumbers = new Set<string>();
  let inText = false;
  let ignoredDepth = 0;
  let tableDepth = 0;
  let table: ManuscriptTableAttrs | undefined;
  let row: string[] | undefined;
  let cell: string[] | undefined;
  let span = 1;
  function addTable(table: ManuscriptTableAttrs) {
    const columns = table.rows.reduce((largest, values) => Math.max(largest, values.length), 0);
    const padded = columns <= tableMaxColumns ? table.rows.map((values) =>
      [...values, ...Array.from({ length: columns - values.length }, () => "")]) : table.rows;
    const before = blocks.at(-1);
    const caption = before && "text" in before && before.caption && clean(before.text).length <= tableMaxCaptionLength ? clean(before.text) : "";
    let parsed = manuscriptTableAttrs.safeParse({ ...table, caption, rows: padded });
    if (table.figure === "bar" && !parsed.success) {
      // A Word user may have edited the title or cells since export. Keep the data even if it no longer charts.
      parsed = manuscriptTableAttrs.safeParse({ caption, firstRowHeader: table.firstRowHeader, rows: padded });
      notices.add("A bar figure could not be restored. Check its caption, headers and values against the original Word file.");
    }
    if (parsed.success) {
      if (caption) blocks.pop();
      blocks.push({ table: parsed.data });
    } else {
      notices.add("Some Word tables exceeded the editable table limits and were included as text. Review the original for their layout.");
      for (const values of table.rows) blocks.push({ text: values.join(" | ") });
    }
  }
  parser.on("doctype", () => { throw new Error("Document declarations are unsupported."); });
  parser.on("opentag", (tag) => {
    if (!wordNamespaces.has(tag.uri)) return;
    // Skip nested Word paragraphs and cells in text boxes without disturbing the enclosing paragraph.
    if (ignoredDepth) { ignoredDepth++; return; }
    const name = tag.local;
    if (name === "document") foundDocument = true;
    if (name === "body") inBody = true;
    if (!inBody) return;
    if (name === "del" || name === "pPrChange" || name === "tblPrChange") { ignoredDepth = 1; return; }
    const attribute = (key: string) => Object.values(tag.attributes).find((value) => value.local === key && wordNamespaces.has(value.uri))?.value;
    if (name === "footnoteReference" && paragraph && !tableDepth && !paragraph.heading && !paragraph.caption &&
        !["1", "true", "on"].includes(attribute("customMarkFollows") ?? "")) {
      const note = notes.get(attribute("id") ?? "");
      if (note && noteCharacters + note.length <= manuscriptMaxCharacters && (paragraph.footnotes?.length ?? 0) < 500) {
        (paragraph.footnotes ??= []).push({ offset: paragraph.text.length, note });
        noteCharacters += note.length;
        return;
      }
    }
    const omitted = unsupportedWordContent.get(name);
    if (omitted) {
      // Word can store two representations of one figure. Report each kind of loss once.
      omissions.set(omitted, tableDepth > 0 || omissions.get(omitted) === true);
      ignoredDepth = 1;
      return;
    }
    if (name === "tbl") {
      if (tableDepth++ === 0) table = { caption: "", firstRowHeader: false, rows: [] };
      else notices.add("Text from nested tables was placed in the containing cell.");
    }
    if (tableDepth === 1 && table) {
      if (name === "tblCaption" && !row && !table.rows.length && attribute("val") === "Bar figure") table.figure = "bar";
      else if (name === "tr") row = [];
      else if (name === "tc") { cell = []; span = 1; }
      else if (name === "gridSpan" && cell) {
        span = Math.max(1, Math.min(Number.parseInt(attribute("val") ?? "1", 10) || 1, tableMaxColumns + 1));
        if (span > 1) notices.add("Merged Word cells were expanded into a rectangular table. Review the cell layout.");
      } else if (["vMerge", "hMerge"].includes(name) && cell) {
        notices.add("Merged Word cells were expanded into a rectangular table. Review the cell layout.");
      } else if (name === "tblHeader" && !table.rows.length && !["0", "false", "off"].includes(attribute("val") ?? "")) {
        table.firstRowHeader = true;
      }
    }
    if (name === "p") {
      paragraph = { text: "" };
      numId = level = undefined;
      inNumbering = false;
    }
    if (name === "numPr") inNumbering = true;
    if (inNumbering && name === "numId") numId = attribute("val");
    if (inNumbering && name === "ilvl") level = attribute("val");
    if (!paragraph) return;
    if (name === "pStyle") {
      const style = attribute("val") ?? "";
      paragraph.heading = /^heading\s*[1-9]$/i.test(style);
      paragraph.caption = /^caption$/i.test(style);
    } else if (name === "t") inText = true;
    else if (name === "tab") paragraph.text += "\t";
    else if (name === "br" || name === "cr") paragraph.text += "\n";
  });
  parser.on("text", (value) => {
    if (paragraph && inText && !ignoredDepth) paragraph.text += cleanCharacters(value);
  });
  parser.on("closetag", (tag) => {
    if (!wordNamespaces.has(tag.uri)) return;
    if (!inBody) return;
    if (ignoredDepth) { ignoredDepth--; return; }
    if (tag.local === "t") inText = false;
    if (tag.local === "numPr") inNumbering = false;
    if (tag.local === "p" && paragraph) {
      if (numId && numId !== "0") {
        const kind = kinds.get(numId);
        if (!kind || (level !== undefined && level !== "0") || tableDepth || paragraph.heading || !clean(paragraph.text)) {
          notices.add("Some list markers could not be imported. Check nested lists, tables and numbering in the original.");
        } else {
          paragraph.listKind = kind;
          if (kind === "number") {
            if (previousNum !== numId && (previousNum || seenNumbers.has(numId))) {
              notices.add("Check list numbering. PenPal numbers consecutive items together and restarts after other paragraphs.");
            }
            seenNumbers.add(numId);
          }
        }
      }
      previousNum = paragraph.listKind === "number" ? numId : undefined;
      if (tableDepth && cell) cell.push(clean(paragraph.text));
      else blocks.push(paragraph);
      paragraph = undefined;
    }
    if (tableDepth === 1 && table) {
      if (tag.local === "tc" && row && cell) {
        row.push(cell.join("\n").trim(), ...Array.from({ length: span - 1 }, () => ""));
        cell = undefined;
      } else if (tag.local === "tr" && row) {
        table.rows.push(row);
        row = undefined;
      }
    }
    if (tag.local === "tbl" && --tableDepth === 0 && table) {
      addTable(table);
      table = undefined;
    }
    if (tag.local === "body") inBody = false;
  });
  parser.write(xml).close();
  if (!foundDocument) throw new Error("The archive does not contain a Word manuscript.");
  for (const [kind, inTable] of omissions) {
    notices.add(kind + " were omitted from the import. " + (inTable
      ? "Check the original Word file, including its table cells." : "Check the original Word file for the missing content."));
  }
  return { blocks, notices: [...notices] };
}

function groups(blocks: ExtractedBlock[]) {
  const sections: ImportedSection[] = [];
  let current: ImportedSection = { heading: "Unlabelled text", paragraphs: [] };
  let characters = 0;
  let paragraphs = 0;
  let partial = false;
  const hasContent = () => current.paragraphs.length || current.tables?.length;
  for (const block of blocks) {
    if ("table" in block) {
      const tableCharacters = tablePlainText(block.table).length;
      if (sections.length >= manuscriptMaxSections || paragraphs >= manuscriptMaxParagraphs || characters + tableCharacters > manuscriptMaxCharacters) {
        partial = true;
        continue;
      }
      (current.tables ??= []).push({ afterParagraphs: current.paragraphs.length, table: block.table });
      paragraphs++;
      characters += tableCharacters;
      continue;
    }
    const notes = block.footnotes ?? [];
    // Whitespace beside a leading or trailing note can be inside the paragraph.
    // Retain the cleaned Word text and its original UTF-16 positions together.
    const text = notes.length ? block.text : clean(block.text);
    if (!text && !notes.length) continue;
    if (block.heading && !notes.length && text.length <= 120) {
      if (hasContent()) sections.push(current);
      current = { heading: text, paragraphs: [] };
      continue;
    }
    const size = text.length + notes.reduce((total, item) => total + item.note.length, 0);
    const lines = text.split("\n").length;
    if (sections.length >= manuscriptMaxSections || paragraphs >= manuscriptMaxParagraphs ||
      characters + size > manuscriptMaxCharacters || text.length > 25_000 || lines > 240 ||
      (notes.length && importedInlineContent(text, notes).length > 500)) {
      partial = true;
      continue;
    }
    if (block.listKind) (current.lists ??= []).push({ index: current.paragraphs.length, kind: block.listKind });
    for (const { offset, note } of notes) {
      (current.footnotes ??= []).push({ index: current.paragraphs.length, note, offset });
    }
    current.paragraphs.push(text);
    paragraphs++;
    characters += size;
  }
  if (hasContent()) sections.push(current);
  return { sections, partial };
}

async function pdfBlocks(bytes: Uint8Array) {
  const { getDocumentProxy, extractText } = await import("unpdf");
  const pdf = await getDocumentProxy(Uint8Array.from(bytes), {
    maxImageSize: 16_777_216, useWorkerFetch: false,
  });
  try {
    if (pdf.numPages > maxPdfPages) return {
      blocks: [], notices: ["This PDF exceeds 60 pages. Upload a smaller range of pages for extraction."],
    };
    const { text } = await extractText(pdf, { mergePages: false });
    const blocks: TextBlock[] = [];
    let empty = 0;
    for (const [index, page] of text.entries()) {
      if (!page.trim()) { empty++; continue; }
      const extracted = plainBlocks(page);
      if (!extracted[0]?.heading) blocks.push({ text: "Page " + (index + 1), heading: true });
      blocks.push(...extracted);
    }
    return { blocks, notices: empty && blocks.length
      ? [empty + " PDF " + (empty === 1 ? "page had" : "pages had") + " no selectable text. Review the original for missing pages."] : [] };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export async function extractManuscript(bytes: Uint8Array, format: ManuscriptFormat): Promise<ImportExtraction> {
  try {
    const extracted = format === "pdf" ? await pdfBlocks(bytes) : format === "docx" ? wordBlocks(bytes)
      : { blocks: plainBlocks(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), notices: [] };
    const { sections, partial } = groups(extracted.blocks);
    const notices = [...extracted.notices];
    if (partial) notices.push("Some text exceeded the draft limits. Review the original and import large chapters in smaller files.");
    if (!sections.length) {
      if (!notices.length) notices.push(format === "pdf"
        ? "No selectable text was found. Use a text-based copy or enter text manually."
        : "No manuscript paragraphs were found. Open the original file to review it.");
      return { state: "needs-text", sections, notices };
    }
    const incomplete = notices.length > 0;
    if (sections.some(section => section.footnotes?.length)) {
      notices.push("Footnotes use plain text and follow their new order in the draft. Check their wording and placement against the original.");
    }
    if (format === "docx") notices.push("Simple lists are editable. Review list numbering and text formatting against the original.");
    if (format === "pdf") notices.push("Imported content uses plain text. Review tables, figures, notes and formatting in the original.");
    return { state: incomplete ? "partial" : "ready", sections, notices };
  } catch {
    return { state: "failed", sections: [], notices: [
      "PenPal couldn’t extract the text. Check whether the file is encrypted or damaged, or try an exported text copy.",
    ] };
  }
}
