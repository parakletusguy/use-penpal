import { NextResponse } from "next/server";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { datasetMaxBytes } from "@/lib/dataset";
import { DatasetImportError, readDatasetFile } from "@/lib/dataset-import";
import { datasetFilename, listDatasets, storeDataset } from "@/lib/datasets";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { analysisWorkerConfig, jamoviWorkerConfig } from "@/lib/analysis-worker";
import { uploadScanFailure, uploadScannerConfigured } from "@/lib/upload-scan";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
export const runtime = "nodejs";
export const maxDuration = 30;
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => reply({ error: "Project not found." }, 404);

export async function GET(request: Request, { params }: Context) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  const offset = new URL(request.url).searchParams.get("offset") ?? "0";
  if (!/^\d{1,6}$/.test(offset)) return reply({ error: "Choose a valid dataset page." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to open this project’s datasets." }, 401);
    if (!await ownsProject(session, id)) return missing();
    return reply({
      ...await listDatasets(session, id, Number(offset)),
      configured: { imports: uploadScannerConfigured(), analysis: Boolean(analysisWorkerConfig() || await jamoviWorkerConfig()) },
    });
  } catch { return reply({ error: "The dataset list could not be opened." }, 503); }
}

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  const file = datasetFilename(request.headers.get("x-penpal-file-name"));
  if (!file || request.headers.get("content-type") !== "application/octet-stream") {
    return reply({ error: "Choose a .csv or .xlsx file with a name up to 180 characters." }, 415);
  }
  const rawSheet = request.headers.get("x-penpal-worksheet");
  if (rawSheet !== null && (file.format === "csv" || !/^\d{1,2}$/.test(rawSheet) || Number(rawSheet) >= 50)) {
    return reply({ error: "Choose a worksheet from this workbook." }, 400);
  }
  const tooLarge = () => reply({ error: "Choose a dataset file up to 3 MB." }, 413);
  if (Number(request.headers.get("content-length")) > datasetMaxBytes) return tooLarge();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to import a dataset." }, 401);
    if (!await ownsProject(session, id)) return missing();
    if (!uploadScannerConfigured()) return reply({ error: "File scanning is unavailable. New imports are paused." }, 503);
    const body = await readBoundedUpload(request, datasetMaxBytes);
    if (!body) return tooLarge();
    if (!body.length) return reply({ error: "Choose a dataset file with data to import." }, 415);
    const scanFailure = await uploadScanFailure(body, request.signal);
    if (scanFailure) return reply({ error: scanFailure.error }, scanFailure.status);
    const fileContent = readDatasetFile(body, file.format, rawSheet === null ? undefined : Number(rawSheet));
    if ("sheets" in fileContent) return reply(fileContent);
    request.signal.throwIfAborted();
    const dataset = await storeDataset(session, id, file, body, fileContent.sheet, fileContent.content);
    return dataset ? reply({ dataset }, 201) : reply({ error: "The dataset could not be saved. Try importing it again." }, 503);
  } catch (error) {
    if (error instanceof DatasetImportError) return reply({ error: error.message }, 422);
    return reply({ error: "The dataset could not be saved. Try importing it again." }, 503);
  }
}
