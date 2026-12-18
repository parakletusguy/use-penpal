import type { DatasetSummary } from "./dataset.ts";

// A lost POST response is ambiguous. Never replay the upload or infer success from a filename.
export async function recoverDatasetImport(fault: unknown, file: File, worksheet: string | undefined,
  listSaved: () => Promise<DatasetSummary[]>) {
  // A 201 with an unreadable body means the server already saved the dataset.
  // A 200 may just be the worksheet picker. Never treat it or a rejection as a save.
  const lostConfirmation = fault instanceof Error && "status" in fault && fault.status === 201;
  if (!lostConfirmation && !(fault instanceof TypeError || (fault instanceof Error && fault.name === "TimeoutError"))) throw fault;
  const csv = file.name.trim().toLowerCase().endsWith(".csv");
  const message = "PenPal couldn’t confirm the import. Check Saved datasets before trying again.";
  // A workbook may still need its worksheet picker. A digest alone cannot identify the sheet.
  if (!csv && !worksheet) throw new Error(message);
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const dataset = (await listSaved()).find(row => row.sha256 === hash && row.size_bytes === file.size &&
      row.format === (csv ? "csv" : "xlsx") && row.sheet_name === (csv ? null : worksheet));
    if (dataset) return { dataset, recovered: true };
  } catch {
    // The read may fail on the same connection. Keep the local file available to the user.
  }
  throw new Error(message);
}
