import { posix } from "node:path";
import { unzipSync } from "fflate";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { createDatasetContent, datasetMaxBytes, datasetMaxCellLength, datasetMaxCells, datasetMaxColumns, datasetMaxRows,
  type DatasetCell, type DatasetContent, type DatasetFormat, type DatasetRow } from "./dataset.ts";

export class DatasetImportError extends Error {}
const decoder = () => new TextDecoder("utf-8", { fatal: true });
const maxArchiveXml = 12 * 1024 * 1024;
const mainNamespaces = new Set([
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main",
]);
const officeRelations = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships",
]);
const packageRelations = "http://schemas.openxmlformats.org/package/2006/relationships";

function checkCell(text: string) {
  if (text.length > datasetMaxCellLength) throw new DatasetImportError("A cell exceeds 4,000 characters. Shorten it and import again.");
  if (!text.isWellFormed() || /[^\P{Cc}\r\n\t]/u.test(text)) throw new DatasetImportError("Use plain text in dataset cells.");
  return text;
}

function validateRows(table: DatasetRow[]) {
  if (table.length < 2) throw new DatasetImportError("Add a header and at least one data row.");
  const [header, ...rows] = table;
  if (rows.length > datasetMaxRows) throw new DatasetImportError("Choose a dataset with up to 10,000 data rows.");
  const width = table.reduce((count, row) => Math.max(count, row.cells.length), 0);
  if (width > datasetMaxColumns || width * rows.length > datasetMaxCells) {
    throw new DatasetImportError("Choose up to 80 columns and 200,000 cells.");
  }
  const content = createDatasetContent(header, rows);
  if (new TextEncoder().encode(JSON.stringify(content)).length > datasetMaxBytes * 2) {
    throw new DatasetImportError("The decoded dataset is too large. Choose a smaller worksheet or file.");
  }
  return content;
}

function readCsv(bytes: Uint8Array) {
  const source = decoder().decode(bytes);
  const rows: DatasetRow[] = [];
  let row: DatasetCell[] = [];
  let cell = "";
  let mode: "plain" | "quoted" | "closed" = "plain";
  function delimiter() {
    if (row.length >= datasetMaxColumns) throw new DatasetImportError("Choose up to 80 columns.");
    row.push(checkCell(cell));
    cell = "";
    mode = "plain";
  }
  function record() {
    delimiter();
    if (rows.length > datasetMaxRows) throw new DatasetImportError("Choose up to 10,000 data rows.");
    rows.push({ number: rows.length + 1, cells: row });
    row = [];
  }
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (mode === "quoted") {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') { cell += '"'; i++; }
      else mode = "closed";
    } else if (char === ",") delimiter();
    else if (char === "\r" || char === "\n") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      record();
    } else if (mode === "closed" || (char === '"' && cell.length)) {
      throw new DatasetImportError("Check that quotes enclose each CSV field and internal quotes are doubled.");
    } else if (char === '"') mode = "quoted";
    else cell += char;
  }
  if (mode === "quoted") throw new DatasetImportError("A CSV cell has an unclosed quote.");
  if (row.length || cell.length || mode === "closed") record();
  return validateRows(rows);
}

const attr = (tag: SaxesTagNS, name: string) => tag.attributes[name]?.value;
function xml(bytes: Uint8Array, open: (tag: SaxesTagNS) => void, close?: (tag: SaxesTagNS) => void, text?: (value: string) => void) {
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => { throw new DatasetImportError("The workbook contains an unsupported XML declaration."); });
  parser.on("opentag", open);
  if (close) parser.on("closetag", close);
  if (text) { parser.on("text", text); parser.on("cdata", text); }
  parser.write(decoder().decode(bytes)).close();
}

function unzipParts(bytes: Uint8Array, paths: string[]) {
  const seen = new Set<string>();
  let total = 0;
  const parts = unzipSync(bytes, { filter: ({ name, originalSize }) => {
    if (!paths.includes(name)) return false;
    total += originalSize;
    if (seen.has(name) || total > maxArchiveXml || originalSize > maxArchiveXml) {
      throw new DatasetImportError("The workbook expands beyond the import limits or contains duplicate entries.");
    }
    seen.add(name);
    return true;
  } });
  if (Object.values(parts).reduce((sum, value) => sum + value.length, 0) > maxArchiveXml) {
    throw new DatasetImportError("The workbook expands beyond the import limits.");
  }
  return parts;
}

function readSharedStrings(bytes?: Uint8Array) {
  if (!bytes) return [];
  const strings: string[] = [];
  let current: string | undefined;
  let collecting = false;
  let phonetic = 0;
  xml(bytes, (tag) => {
    if (!mainNamespaces.has(tag.uri)) return;
    if (tag.local === "si") current = "";
    if (tag.local === "rPh") phonetic++;
    if (tag.local === "t" && !phonetic) collecting = true;
  }, (tag) => {
    if (!mainNamespaces.has(tag.uri)) return;
    if (tag.local === "t") collecting = false;
    if (tag.local === "rPh") phonetic--;
    if (tag.local === "si" && current !== undefined) {
      if (strings.length >= datasetMaxCells) throw new DatasetImportError("The workbook has too many shared strings.");
      strings.push(current);
      current = undefined;
    }
  }, (chunk) => { if (collecting && current !== undefined) current += chunk; });
  return strings;
}

function dateStyles(bytes?: Uint8Array) {
  if (!bytes) return [];
  const custom = new Map<number, string>();
  const formats: number[] = [];
  let cellFormats = false;
  xml(bytes, (tag) => {
    if (!mainNamespaces.has(tag.uri)) return;
    const format = Number(attr(tag, "numFmtId"));
    if (tag.local === "numFmt" && Number.isInteger(format)) custom.set(format, attr(tag, "formatCode") ?? "");
    if (tag.local === "cellXfs") cellFormats = true;
    if (tag.local === "xf" && cellFormats) formats.push(format);
  }, (tag) => { if (mainNamespaces.has(tag.uri) && tag.local === "cellXfs") cellFormats = false; });
  return formats.map((format) => {
    if ((format >= 14 && format <= 17) || format === 22 || (format >= 27 && format <= 36) || (format >= 50 && format <= 58)) return true;
    const code = custom.get(format)?.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
    return Boolean(code && /[dy]/i.test(code));
  });
}

function parseExcelDate(value: string, startsIn1904: boolean): DatasetCell {
  const serial = Number(value);
  const day = Math.trunc(serial);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465 || (!startsIn1904 && day === 60)) return { raw: value, issue: "invalid-date" };
  const epoch = startsIn1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, day < 60 ? 31 : 30);
  const date = new Date(epoch + Math.round(serial * 86_400_000)).toISOString();
  return date.length !== 24 ? { raw: value, issue: "invalid-date" } : Number.isInteger(serial) ? date.slice(0, 10) : date;
}

function colIndex(letters: string) {
  let column = 0;
  for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
}

function worksheetRows(bytes: Uint8Array, strings: string[], dates: boolean[], startsIn1904: boolean) {
  let row: DatasetRow | undefined;
  let cell: { index: number; type?: string; style: number; value: string; formula: boolean } | undefined;
  let collecting = false;
  let inSheetData = false;
  const rows: DatasetRow[] = [];
  let lastNumber = 0;
  xml(bytes, (tag) => {
    if (!mainNamespaces.has(tag.uri)) return;
    if (tag.local === "sheetData") inSheetData = true;
    if (!inSheetData) return;
    if (tag.local === "row") {
      const number = Number(attr(tag, "r") ?? lastNumber + 1);
      if (!Number.isInteger(number) || number <= lastNumber || number > 1_048_576) throw new DatasetImportError("The worksheet row numbers are invalid.");
      lastNumber = number;
      row = { number, cells: [] };
    }
    if (tag.local === "c" && row) {
      const ref = attr(tag, "r");
      const address = ref && /^([A-Z]{1,3})([1-9]\d*)$/.exec(ref);
      if (ref && (!address || Number(address[2]) !== row.number)) throw new DatasetImportError("The worksheet has an invalid cell address.");
      const index = address ? colIndex(address[1]) : row.cells.length;
      if (index < row.cells.length) throw new DatasetImportError("The worksheet cell addresses are out of order.");
      cell = { index, type: attr(tag, "t"), style: Number(attr(tag, "s") ?? 0), value: "", formula: false };
    }
    if (!cell) return;
    if (tag.local === "v" || (tag.local === "t" && cell.type === "inlineStr")) collecting = true;
    if (tag.local === "f") cell.formula = true;
  }, (tag) => {
    if (!mainNamespaces.has(tag.uri)) return;
    if (tag.local === "v" || tag.local === "t") collecting = false;
    if (tag.local === "c" && cell && row) {
      const text = cell.value;
      let value: DatasetCell = null;
      if (cell.formula) value = { raw: "Formula cell", issue: "formula" };
      else if (text) {
        if (cell.type === "s") {
          value = /^\d+$/.test(text) ? strings[Number(text)] ?? null : null;
          if (value === null) throw new DatasetImportError("The worksheet references a missing shared value.");
        } else if (cell.type === "e") value = { raw: text, issue: "spreadsheet-error" };
        else if (cell.type === "b") value = text === "1" ? "true" : text === "0" ? "false" : { raw: text, issue: "spreadsheet-error" };
        else if ((!cell.type || cell.type === "n") && dates[cell.style]) value = parseExcelDate(text, startsIn1904);
        else value = text;
      }
      if (value !== null) {
        if (cell.index >= datasetMaxColumns) throw new DatasetImportError("Choose a worksheet with up to 80 populated columns.");
        while (row.cells.length < cell.index) row.cells.push(null);
        if (typeof value === "string") checkCell(value);
        else checkCell(value.raw);
        row.cells.push(value);
      }
      cell = undefined;
    }
    if (tag.local === "row" && row) {
      if (row.cells.length) {
        if (rows.length > datasetMaxRows) throw new DatasetImportError("Choose a worksheet with up to 10,000 data rows.");
        rows.push(row);
      }
      row = undefined;
    }
    if (tag.local === "sheetData") inSheetData = false;
  }, (chunk) => { if (cell && collecting) cell.value += chunk; });
  return rows;
}

type ImportResult = { content: DatasetContent; sheet: string | null } | { sheets: string[] };
function readWorkbook(bytes: Uint8Array, selection?: number): ImportResult {
  const workbookPath = "xl/workbook.xml";
  const relationsPath = "xl/_rels/workbook.xml.rels";
  const archive = unzipParts(bytes, [workbookPath, relationsPath]);
  if (!archive[workbookPath] || !archive[relationsPath]) throw new DatasetImportError("Choose a readable XLSX workbook.");
  const relations = new Map<string, { path: string; kind: string }>();
  xml(archive[relationsPath], (tag) => {
    if (tag.uri !== packageRelations || tag.local !== "Relationship" || attr(tag, "TargetMode") === "External") return;
    const id = attr(tag, "Id"), target = attr(tag, "Target"), kind = attr(tag, "Type")?.split("/").at(-1);
    if (!id || !target || !kind || /[:\\?#]/.test(target)) return;
    const path = target.startsWith("/") ? posix.normalize(target.slice(1)) : posix.normalize(posix.join("xl", target));
    if (path.startsWith("xl/")) relations.set(id, { path, kind });
  });
  const sheets: { name: string; path: string }[] = [];
  let startsIn1904 = false;
  xml(archive[workbookPath], (tag) => {
    if (!mainNamespaces.has(tag.uri)) return;
    if (tag.local === "workbookPr") startsIn1904 = ["true", "1"].includes(attr(tag, "date1904") ?? "");
    if (tag.local !== "sheet") return;
    const name = attr(tag, "name");
    const id = Object.values(tag.attributes).find(({ uri, local }) => officeRelations.has(uri) && local === "id")?.value;
    const target = id && relations.get(id);
    if (name && name.length <= 180 && target && target.kind === "worksheet") sheets.push({ name: checkCell(name), path: target.path });
  });
  if (sheets.length < 1 || sheets.length > 50) throw new DatasetImportError("Choose a workbook with one to fifty worksheets.");
  if (selection === undefined && sheets.length > 1) return { sheets: sheets.map(({ name }) => name) };
  const sheet = sheets[selection ?? 0];
  if (!sheet) throw new DatasetImportError("Choose a worksheet from this workbook.");
  const styles = [...relations.values()].find(({ kind }) => kind === "styles")?.path;
  const strings = [...relations.values()].find(({ kind }) => kind === "sharedStrings")?.path;
  const parts = unzipParts(bytes, [sheet.path, ...(styles ? [styles] : []), ...(strings ? [strings] : [])]);
  if (!parts[sheet.path]) throw new DatasetImportError("The selected worksheet could not be opened.");
  const rows = worksheetRows(parts[sheet.path], readSharedStrings(strings ? parts[strings] : undefined),
    dateStyles(styles ? parts[styles] : undefined), startsIn1904);
  const content = validateRows(rows);
  const blankRows = rows.some(({ number }, index) => index > 0 && number > rows[index - 1].number + 1);
  if (blankRows) content.notices.push("Empty worksheet rows are omitted. Preview row numbers match the original worksheet.");
  return { sheet: sheet.name, content };
}

export function readDatasetFile(bytes: Uint8Array, format: DatasetFormat, sheet?: number): ImportResult {
  if (!bytes.length || bytes.length > datasetMaxBytes) throw new DatasetImportError("Choose a nonempty file up to 3 MB.");
  try {
    return format === "csv" ? { sheet: null, content: readCsv(bytes) } : readWorkbook(bytes, sheet);
  } catch (error) {
    if (error instanceof DatasetImportError) throw error;
    throw new DatasetImportError(format === "csv" ? "Choose a UTF-8 comma-separated CSV file." : "Choose a readable XLSX workbook.");
  }
}
