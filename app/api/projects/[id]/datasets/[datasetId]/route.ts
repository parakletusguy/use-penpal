import { NextResponse } from "next/server";
import { cleanedDatasetCsv, streamExport } from "@/lib/analysis-export";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { datasetEditInput } from "@/lib/dataset";
import { originalDataset, readDatasetForAnalysis, readDatasetView, saveDatasetRevision } from "@/lib/datasets";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string; datasetId: string }> };
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const missing = () => reply({ error: "Dataset or revision not found." }, 404);
const conflict = () => reply({ error: "A newer cleaning revision was saved. Reopen the dataset before editing." }, 409);
async function datasetScope({ params }: Context) {
  const { id: projectId, datasetId } = await params;
  if (![projectId, datasetId].every((value) => projectIdSchema.safeParse(value).success)) return missing();
  const session = await getSession();
  if (!session) return reply({ error: "Sign in again to open this dataset." }, 401);
  if (!await ownsProject(session, projectId)) return missing();
  return { session, projectId, datasetId };
}

export async function GET(request: Request, context: Context) {
  try {
    const scope = await datasetScope(context);
    if (scope instanceof Response) return scope;
    const query = new URL(request.url).searchParams;
    if (query.get("download") === "1") {
      const file = await originalDataset(scope);
      if (!file) return missing();
      const filename = encodeURIComponent(file.name).replace(/['()*]/g, (character) => "%" + character.charCodeAt(0).toString(16));
      return new Response(file.bytes, { headers: { ...headers, "Content-Type": "application/octet-stream", "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "attachment; filename*=UTF-8''" + filename } });
    }
    const value = query.get("version");
    if (value !== null && (!/^\d{1,10}$/.test(value) || Number(value) > 2_000_000_000)) {
      return reply({ error: "Choose a saved cleaning revision." }, 400);
    }
    if (query.get("download") === "cleaned") {
      if (value === null) return reply({ error: "Choose a saved cleaning revision." }, 400);
      const source = await readDatasetForAnalysis(scope, Number(value));
      if (!source) return missing();
      const csv = cleanedDatasetCsv(source.content, source.settings);
      return new Response(streamExport(csv), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="dataset-${scope.datasetId}-revision-${Number(value)}.csv"`,
        "X-Content-Type-Options": "nosniff" } });
    }
    const view = await readDatasetView(scope, value === null ? undefined : Number(value));
    return view ? reply({ view }) : missing();
  } catch { return reply({ error: "The dataset could not be opened." }, 503); }
}

export async function PATCH(request: Request, context: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the cleaning settings as JSON." }, 415);
  }
  try {
    const scope = await datasetScope(context);
    if (scope instanceof Response) return scope;
    const bytes = await readBoundedUpload(request, 256_000);
    if (!bytes) return reply({ error: "The cleaning settings are too large." }, 413);
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return reply({ error: "Check the cleaning settings and try again." }, 400); }
    const input = datasetEditInput.safeParse(raw);
    if (!input.success) return reply({ error: input.error.issues[0]?.message ?? "Check the cleaning settings." }, 400);
    if (input.data.action === "preview") {
      const view = await readDatasetView(scope, undefined, input.data.settings);
      if (!view) return reply({ error: "The settings must match the dataset’s columns." }, 422);
      return view.latestVersion === input.data.version ? reply({ view }) : conflict();
    }
    const result = await saveDatasetRevision(scope, input.data);
    if (result.status === "conflict") return conflict();
    if (result.status === "not-found") return missing();
    if (result.status !== "saved") return reply({ error: "The settings could not be saved. Check the column names and revision." }, 422);
    const view = await readDatasetView(scope, result.version);
    return view ? reply({ view }, 201) : reply({ error: "The revision was saved. Reopen the dataset to view it." }, 503);
  } catch { return reply({ error: "The cleaning settings could not be processed." }, 503); }
}
