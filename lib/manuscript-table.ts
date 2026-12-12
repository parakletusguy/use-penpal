import { z } from "zod";

export const tableMaxRows = 50;
export const tableMaxColumns = 8;
export const tableMaxCellLength = 1500;
export const tableMaxCaptionLength = 160;
const plainText = (limit: number) => z.string().max(limit).refine((value) => value.isWellFormed() && !value.includes("\u0000"));

export const manuscriptTableAttrs = z.strictObject({
  caption: plainText(tableMaxCaptionLength), firstRowHeader: z.boolean(),
  rows: z.array(z.array(plainText(tableMaxCellLength)).min(1).max(tableMaxColumns)).min(1).max(tableMaxRows),
}).refine(({ rows }) => rows.every((row) => row.length === rows[0].length));

export const manuscriptTableBlock = z.strictObject({ type: z.literal("manuscriptTable"), attrs: manuscriptTableAttrs });
export type ManuscriptTableAttrs = z.infer<typeof manuscriptTableAttrs>;

export function tablePlainText(table: ManuscriptTableAttrs) {
  return [table.caption, ...table.rows.map((row) => row.join(" | "))].filter(Boolean).join("\n");
}
