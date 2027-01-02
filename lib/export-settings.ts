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

export function matchesExport(response: Response, format: ExportFormat, version: number, confirmed: boolean) {
  const expected = format === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    : format === "pdf" ? "application/pdf" : "text/plain";
  const received = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  return response.status === 200 && !response.redirected && received === expected &&
    response.headers.get("x-penpal-revision") === String(version + 1) &&
    response.headers.get("x-penpal-readiness") === (confirmed ? "verified-ready" : "draft");
}

export function exportFailure(failure: unknown, operation: "preview" | "download", timedOut: boolean) {
  if (timedOut || (failure instanceof Error && failure.name === "TimeoutError")) {
    return operation === "preview"
      ? "The export preview took too long. Your saved revision is unchanged. Refresh the preview to try again."
      : "The download took too long. No file was saved. Try the download again.";
  }
  if (failure instanceof TypeError) return "Couldn’t reach PenPal. Check your connection and try again.";
  return failure instanceof Error ? failure.message : "The export could not be prepared. Try again.";
}

export function exportFilename(filename: string, format: ExportFormat) {
  if (format === "docx") return filename;
  return filename.replace(/\.docx$/, format === "pdf" ? ".pdf" : ` - ${format}.txt`);
}
