import { after, NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { analysisManifest, AnalysisArchiveConflict, analysisRunnerFile, buildAnalysisArchive, streamExport } from "@/lib/analysis-export";
import { encodeAnalysisJob, packAnalysisJob } from "@/lib/analysis-job";
import { analysisRunInput } from "@/lib/analysis-run";
import { frequencyOutput } from "@/lib/analysis-writing";
import { csvLine } from "@/lib/spreadsheet-csv";
import { beginAnalysis, executeAnalysis, listAnalysisRuns, readAnalysisRun, type AnalysisScope } from "@/lib/analysis-run-store";
import { analysisWorkerConfig, jamoviWorkerConfig } from "@/lib/analysis-worker";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { readDatasetForAnalysis } from "@/lib/datasets";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

export const maxDuration = 60;
type Context = { params: Promise<{ id: string; datasetId: string }> };
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const missing = () => reply({ error: "Dataset or analysis run not found." }, 404);
const unavailable = () => reply({ error: "The analysis service is temporarily unavailable." }, 503);

async function scopeFor({ params }: Context): Promise<AnalysisScope | Response> {
  const { id: projectId, datasetId } = await params;
  if (![projectId, datasetId].every((id) => projectIdSchema.safeParse(id).success)) return missing();
  const session = await getSession();
  if (!session) return reply({ error: "Sign in again to open this project’s analysis runs." }, 401);
  return await ownsProject(session, projectId) ? { session, projectId, datasetId } : missing();
}

export async function GET(request: Request, context: Context) {
  try {
    const scope = await scopeFor(context);
    if (scope instanceof Response) return scope;
    const query = new URL(request.url).searchParams;
    const id = query.get("run");
    const download = query.get("download");
    if (download !== null && (query.getAll("download").length !== 1 || query.getAll("run").length !== 1 ||
        !["manifest", "selected", "package", "frequencies"].includes(download))) {
      return reply({ error: "Choose one analysis run and one download type." }, 400);
    }
    if (id === null) {
      const offset = query.get("offset") ?? "0";
      if (!/^\d{1,6}$/.test(offset)) return reply({ error: "Choose a valid history page." }, 400);
      return reply({ ...await listAnalysisRuns(scope, Number(offset)), available: Boolean(analysisWorkerConfig()),
        jamoviAvailable: Boolean(await jamoviWorkerConfig()) });
    }
    if (!projectIdSchema.safeParse(id).success) return missing();
    const run = await readAnalysisRun(scope, id);
    if (!run) return missing();
    if (download === "frequencies") {
      // This download never reads the dataset, the script or any individual input rows.
      const table = frequencyOutput(run, scope.datasetId);
      if (!table) return reply({ error: "This run has no complete frequency table to download." }, 422);
      const csv = "\uFEFF" + [table.columns, ...table.rows].map(csvLine).join("\r\n") + "\r\n";
      return new Response(csv, { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="analysis-${id}-frequencies.csv"`, "X-Content-Type-Options": "nosniff" } });
    }
    if (download === "manifest") {
      const manifest = analysisManifest(run);
      if (!manifest) return missing();
      return new Response(JSON.stringify(manifest, null, 2) + "\n", { headers: { ...headers, "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="analysis-${id}-manifest.json"`, "X-Content-Type-Options": "nosniff" } });
    }
    if (download === "package" || download === "selected") {
      if (!run.manifest || !run.result) return missing();
      const runnerFile = analysisRunnerFile(run.manifest.runnerVersion);
      const source = await readDatasetForAnalysis(scope, run.dataset_revision);
      if (!source) return missing();
      const [runner, requirements] = await Promise.all([
        readFile(join(process.cwd(), "workers", "analysis", runnerFile)),
        runnerFile === "runner.R" ? new Uint8Array() : readFile(join(process.cwd(), "workers", "analysis", "requirements.txt")),
      ]);
      const selected = download === "selected";
      const archive = buildAnalysisArchive(run, source, { runner, requirements }, selected ? "selected" : "all");
      return new Response(streamExport(archive), { headers: { ...headers, "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="analysis-${id}${selected ? "-selected" : ""}.zip"`, "X-Content-Type-Options": "nosniff" } });
    }
    return reply({ run });
  } catch (error) {
    return error instanceof AnalysisArchiveConflict ? reply({ error: error.message }, 409) : unavailable();
  }
}

export async function POST(request: Request, context: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the analysis settings as JSON." }, 415);
  }
  try {
    const scope = await scopeFor(context);
    if (scope instanceof Response) return scope;
    const python = analysisWorkerConfig();
    const jamovi = await jamoviWorkerConfig();
    if (!python && !jamovi) return unavailable();
    const bytes = await readBoundedUpload(request, 24_000);
    if (!bytes) return reply({ error: "The analysis settings are too large." }, 413);
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return reply({ error: "Check the analysis settings and try again." }, 400); }
    const input = analysisRunInput.safeParse(raw);
    if (!input.success) return reply({ error: "Choose a supported procedure and valid columns." }, 400);
    const worker = input.data.parameters.engine === "jamovi" ? jamovi : python;
    if (!worker) return unavailable();
    const ready = await readDatasetForAnalysis(scope, input.data.revision);
    if (!ready) return missing();
    let job, body;
    try {
      job = packAnalysisJob(ready.dataset, input.data.revision, ready.content, ready.settings, input.data.parameters);
      body = encodeAnalysisJob(job);
    }
    catch (fault) { return reply({ error: fault instanceof Error ? fault.message : "Choose valid analysis columns." }, 422); }
    const status = await beginAnalysis(scope, input.data);
    if (status === "not-found") return missing();
    if (status === "invalid") return reply({ error: "Check the saved revision and analysis settings." }, 422);
    if (status === "busy") return reply({ error: "Another analysis is running. Wait for it to finish before starting a new run." }, 409);
    if (status === "conflict") return reply({ error: "This run identifier already has different settings." }, 409);
    const id = input.data.id;
    if (status === "started") after(() => executeAnalysis(scope, id, worker, job, body));
    return reply({ id }, 202);
  } catch { return unavailable(); }
}
