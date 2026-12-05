import { z } from "zod";

export const exportPageSizes = {
  a4: { label: "A4", pdf: "A4", width: 11906, height: 16838 },
  letter: { label: "US Letter", pdf: "LETTER", width: 12240, height: 15840 },
} as const;

const exportText = (length: number) => z.string().trim().max(length).refine((value) => value.isWellFormed() && !value.includes("\u0000"));
export const exportSettingsSchema = z.strictObject({
  pageSize: z.enum(["a4", "letter"]), authorLine: exportText(240), aiStatement: exportText(2400), evidenceAudit: z.boolean(),
});
export type ExportSettings = z.infer<typeof exportSettingsSchema>;
export const defaultExportSettings: ExportSettings = { pageSize: "a4", authorLine: "", aiStatement: "", evidenceAudit: false };
export const exportFormats = ["docx", "pdf", "warnings", "readiness"] as const;
export type ExportFormat = typeof exportFormats[number];

export function exportFilename(filename: string, format: ExportFormat) {
  if (format === "docx") return filename;
  return filename.replace(/\.docx$/, format === "pdf" ? ".pdf" : ` - ${format}.txt`);
}
