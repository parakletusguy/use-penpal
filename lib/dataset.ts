import { z } from "zod";

export const datasetMaxBytes = 3 * 1024 * 1024;
export const datasetMaxRows = 10_000;
export const datasetMaxColumns = 80;
export const datasetMaxCells = 200_000;
export const datasetMaxCellLength = 4000;
export const datasetParserVersion = 1;
export const datasetTypes = ["text", "number", "boolean", "date"] as const;
export const datasetTypeLabels = { text: "Text", number: "Number", boolean: "Boolean", date: "Date" } as const;
export type DatasetType = typeof datasetTypes[number];
export type DatasetFormat = "csv" | "xlsx";
export type DatasetCell = string | null | { raw: string; issue: "formula" | "spreadsheet-error" | "invalid-date" };
export type DatasetRow = { number: number; cells: DatasetCell[] };
export type DatasetHeader = { original: string; name: string; type: DatasetType };
export type DatasetContent = { columns: DatasetHeader[]; rows: DatasetRow[]; notices: string[] };
export type DatasetSummary = {
  id: string; file_name: string; format: DatasetFormat; sheet_name: string | null; size_bytes: number; sha256: string;
  row_count: number; column_count: number; parser_version: number; created_at: string;
};
const label = z.string().trim().min(1).max(180).refine((value) => value.isWellFormed() && !/\p{Cc}/u.test(value));
const missingToken = z.string().trim().min(1).max(80).refine((value) => value.isWellFormed() && !/\p{Cc}/u.test(value));
const measurementUnit = z.string().trim().min(1).max(32)
  .refine(value => value.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value), "Use a single line for the unit.");

// The label travels through the existing job and saved dataset revision.
// An unlabelled column keeps exactly the same name, including on historical replays.
export function datasetColumnLabel(column: { name: string; unit?: string }) {
  return column.unit ? column.name + " (" + column.unit + ")" : column.name;
}

const datasetColumnInput = z.strictObject({ name: label, unit: measurementUnit.optional(), type: z.enum(datasetTypes), included: z.boolean(), trimText: z.boolean(),
  missingTokens: z.array(missingToken).max(16).transform((values) => [...new Set(values)]) });
export const datasetSettings = z.array(datasetColumnInput).min(1).max(datasetMaxColumns).superRefine((columns, context) => {
  if (!columns.some(({ included }) => included)) context.addIssue({ code: "custom", message: "Keep at least one column." });
  const names = columns.map(({ name }) => name.toLowerCase());
  if (new Set(names).size !== names.length) context.addIssue({ code: "custom", message: "Use a different name for each column." });
  const labels = new Set<string>();
  for (const column of columns) {
    if (column.unit && column.type !== "number") {
      context.addIssue({ code: "custom", message: "Only numeric columns can have a measurement unit." });
    }
    const display = datasetColumnLabel(column);
    if (display.length > 180) {
      context.addIssue({ code: "custom", message: "Shorten the column name or unit to fit 180 characters including parentheses." });
    }
    if (labels.has(display.toLowerCase())) context.addIssue({ code: "custom", message: "Column names must remain distinct with their units." });
    labels.add(display.toLowerCase());
  }
});
export type DatasetColumnSetting = z.infer<typeof datasetColumnInput>;
export const datasetEditInput = z.strictObject({
  action: z.enum(["preview", "save"]), version: z.number().int().min(0).max(2_000_000_000), operationId: z.uuid(),
  settings: datasetSettings, restoredFrom: z.number().int().min(0).max(2_000_000_000).nullable(),
});
export type DatasetEditInput = z.infer<typeof datasetEditInput>;
export type DatasetRevision = { version: number; created_at: string; restored_from: number | null };
export type DatasetDictionaryEntry = DatasetHeader & { column: number; missing: number; invalid: number;
  examples: { row: number; value: string; reason: string }[] };
export type DatasetPreviewCell = { state: "valid" | "missing" | "invalid"; display: string };
export type DatasetView = { dataset: DatasetSummary; revision: number; latestVersion: number; history: DatasetRevision[];
  settings: DatasetColumnSetting[]; dictionary: DatasetDictionaryEntry[]; notices: string[];
  preview: { row: number; values: DatasetPreviewCell[] }[] };

const booleanValues: Readonly<Record<string, boolean>> = { true: true, false: false, yes: true, no: false };
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const date = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/;
const short = (value: string, max: number) => value.length <= max ? value : value.slice(0, max - 1).toWellFormed() + "…";

type EvaluatedCell = { state: "valid"; value: string | number | boolean } | { state: "missing" } |
  { state: "invalid"; raw: string; reason: string };

export function evaluateDatasetCell(cell: DatasetCell | undefined, setting: DatasetColumnSetting): EvaluatedCell {
  if (cell && typeof cell === "object") {
    const reason = { formula: "Formula cell", "spreadsheet-error": "Spreadsheet error", "invalid-date": "Invalid Excel date" }[cell.issue];
    return { state: "invalid", raw: cell.raw, reason };
  }
  const raw = cell ?? "";
  const value = raw.trim();
  if (!value || setting.missingTokens.includes(value)) return { state: "missing" };
  if (setting.type === "text") return { state: "valid", value: setting.trimText ? value : raw };
  if (setting.type === "boolean" && Object.hasOwn(booleanValues, value.toLowerCase())) {
    return { state: "valid", value: booleanValues[value.toLowerCase()] };
  }
  if (setting.type === "number" && numeric.test(value)) {
    const number = Number(value);
    if (Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number)) && (number !== 0 || !/[1-9]/.test(value.split(/e/i)[0]))) {
      return { state: "valid", value: number };
    }
  }
  if (setting.type === "date" && date.test(value)) {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value.slice(0, 10)) {
      return { state: "valid", value: value.length === 10 ? value : parsed.toISOString() };
    }
  }
  const reason = { number: "Expected a finite number within safe precision", boolean: "Expected Yes, No, True or False",
    date: "Expected a valid ISO date" }[setting.type];
  return { state: "invalid", raw, reason };
}

export function originalDatasetSettings(content: DatasetContent): DatasetColumnSetting[] {
  return content.columns.map(({ name, type }) => ({ name, type, included: true, trimText: false, missingTokens: [] }));
}

export function createDatasetContent(header: DatasetRow, rows: DatasetRow[]): DatasetContent {
  const width = rows.reduce((count, row) => Math.max(count, row.cells.length), header.cells.length);
  const names = new Set<string>();
  const notices: string[] = [];
  const columns: DatasetHeader[] = [];
  let adjustedHeaders = false;
  for (let index = 0; index < width; index++) {
    const cell = header.cells[index];
    const original = typeof cell === "string" ? cell : "";
    const preferred = short(original.replace(/\p{Cc}/gu, " ").trim(), 165) || "Column " + (index + 1);
    let name = preferred;
    for (let suffix = 2; names.has(name.toLowerCase()); suffix++) name = preferred + " (" + suffix + ")";
    names.add(name.toLowerCase());
    adjustedHeaders ||= name !== original;
    let observed = 0;
    const counts = { number: 0, boolean: 0, date: 0 };
    for (const row of rows) {
      const value = row.cells[index];
      if (typeof value !== "string" || !value.trim()) continue;
      observed++;
      const input = value.trim();
      if (Object.hasOwn(booleanValues, input.toLowerCase())) counts.boolean++;
      else if (date.test(input)) counts.date++;
      else if (numeric.test(input) && !/^[+-]?0\d/.test(input) && Number.isFinite(Number(input)) &&
        (!Number.isInteger(Number(input)) || Number.isSafeInteger(Number(input)))) counts.number++;
    }
    const type = (["number", "boolean", "date"] as const).find((item) => observed > 0 && counts[item] / observed >= .8) ?? "text";
    columns.push({ original, name, type });
  }
  if (adjustedHeaders) notices.push("Blank, duplicate or long headers received distinct display names. The original file retains its headers.");
  return { columns, rows, notices };
}

export function inspectDataset(content: DatasetContent, settings: DatasetColumnSetting[]) {
  const dictionary: DatasetDictionaryEntry[] = content.columns.map((item, index) => ({ ...item, column: index + 1,
    missing: 0, invalid: 0, examples: [] }));
  const preview: DatasetView["preview"] = [];
  for (const [index, row] of content.rows.entries()) {
    const values: DatasetPreviewCell[] = [];
    settings.forEach((setting, column) => {
      const evaluated = evaluateDatasetCell(row.cells[column], setting);
      const entry = dictionary[column];
      if (evaluated.state === "missing") entry.missing++;
      if (evaluated.state === "invalid") {
        entry.invalid++;
        if (entry.examples.length < 3) entry.examples.push({ row: row.number, value: short(evaluated.raw, 100), reason: evaluated.reason });
      }
      if (index < 20) values.push({ state: evaluated.state, display: evaluated.state === "valid" ? short(String(evaluated.value), 180)
        : evaluated.state === "invalid" ? short(evaluated.raw, 180) : "" });
    });
    if (index < 20) preview.push({ row: row.number, values });
  }
  return { dictionary, preview, notices: content.notices };
}
