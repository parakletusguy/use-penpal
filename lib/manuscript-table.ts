import { z } from "zod";

export const tableMaxRows = 50;
export const tableMaxColumns = 8;
export const tableMaxCellLength = 1500;
export const tableMaxCaptionLength = 160;
const plainText = (limit: number) => z.string().max(limit).refine((value) => value.isWellFormed() && !value.includes("\u0000"));

const tableFields = z.strictObject({
  figure: z.literal("bar").nullish(),
  caption: plainText(tableMaxCaptionLength), firstRowHeader: z.boolean(),
  rows: z.array(z.array(plainText(tableMaxCellLength)).min(1).max(tableMaxColumns)).min(1).max(tableMaxRows),
}).refine(({ rows }) => rows.every((row) => row.length === rows[0].length));

export const figureMaxRows = 20;
type TableFields = z.infer<typeof tableFields>;

// The saved cells are the only source of both the visible labels and the bar lengths.
export function barFigureProblem({ caption, rows, firstRowHeader }: TableFields): string | undefined {
  if (!firstRowHeader || rows[0]?.length !== 2) return "Use two columns with a header row.";
  if (rows.length < 2 || rows.length > figureMaxRows + 1) return "Add 1 to 20 data rows below the headers.";
  if (!caption.trim()) return "Add a caption that describes the figure.";
  if (/·\s*Run\s+[\da-f-]{8}/iu.test(caption) || (rows[0][0].trim() === "Statistic" && rows[0][1].trim() === "Value")) {
    return "Keep analysis statistics in a table. A bar figure compares one measure across categories.";
  }
  const label = (value: string) => value.trim().length > 0 && value.length <= 80 && !/[\p{Cc}\u2028\u2029]/u.test(value);
  if (!rows[0].every(label)) return "Name both columns in 80 characters or fewer. Include any unit in the second header.";
  const categories = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (!index) continue;
    const category = row[0]?.trim().normalize("NFC");
    if (!category || !label(row[0]) || categories.has(category)) {
      return "Give row " + (index + 1) + " a unique category label of up to 80 characters.";
    }
    categories.add(category);
    const value = row[1]?.trim();
    if (!value || !label(row[1]) || !/^(?:\d+|\d*\.\d+)$/u.test(value) || value.replace(".", "").length > 15) {
      return "Enter a nonnegative number of up to 15 digits in row " + (index + 1) + ". Use a decimal point and omit units and commas.";
    }
  }
}

export const manuscriptTableAttrs = tableFields.refine(table => !table.figure || !barFigureProblem(table))
  .transform(table => {
    // Omit the editor default so reopening an ordinary table does not create a revision.
    if (table.figure == null) delete table.figure;
    return table;
  });

export const manuscriptTableBlock = z.strictObject({ type: z.literal("manuscriptTable"), attrs: manuscriptTableAttrs });
export type ManuscriptTableAttrs = z.infer<typeof manuscriptTableAttrs>;

export function barRatios(table: ManuscriptTableAttrs) {
  if (table.figure !== "bar" || barFigureProblem(table)) return undefined;
  const values = table.rows.slice(1).map(row => Number(row[1]));
  const maximum = Math.max(...values);
  return values.map(value => maximum ? value / maximum : 0);
}

export function tablePlainText(table: ManuscriptTableAttrs) {
  return [table.figure ? "[Bar figure] " + table.caption : table.caption, ...table.rows.map((row) => row.join(" | "))].filter(Boolean).join("\n");
}
