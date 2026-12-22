import "server-only";
import { observeServiceFailure } from "@/lib/service-monitor";
import type { AnalysisJob } from "@/lib/analysis-job";
import type { AnalysisRun, AnalysisRunInput, AnalysisRunSummary, AnalysisWorkerResponse } from "@/lib/analysis-run";
import { analysisWorkerConfig, runAnalysisWorker } from "@/lib/analysis-worker";
import { writer, type getSession } from "@/lib/supabase";

export type AnalysisScope = { session: NonNullable<Awaited<ReturnType<typeof getSession>>>; projectId: string; datasetId: string };
type Worker = NonNullable<ReturnType<typeof analysisWorkerConfig>>;
const table = "research_analysis_runs";
const summary = "id,status,dataset_revision,parameters,created_at,finished_at,error_code";
const expiry = 90_000;

function displayStatus<T extends AnalysisRunSummary>(row: T): T {
  const expires = new Date(row.created_at).getTime() + expiry;
  return row.status === "running" && expires <= Date.now() ? {
    ...row, status: "failed", error_code: "expired", finished_at: new Date(expires).toISOString(),
  } : row;
}

const filteredRuns = ({ session, projectId, datasetId }: AnalysisScope, columns: string) => session.client.from(table).select(columns)
  .eq("owner_id", session.id).eq("project_id", projectId).eq("dataset_id", datasetId);

export async function listAnalysisRuns(scope: AnalysisScope, offset: number) {
  const size = 20;
  const { data, error } = await filteredRuns(scope, summary).order("created_at", { ascending: false })
    .order("id", { ascending: false }).range(offset, offset + size);
  if (error) throw error;
  return { runs: (data.slice(0, size) as unknown as AnalysisRunSummary[]).map(displayStatus), next: data.length > size ? offset + size : null };
}

// References in editable prose are untrusted. Scope the entire page of lookups
// to this signed-in owner and project, including after a manuscript is copied.
export async function readManuscriptRuns({ session, projectId }: Pick<AnalysisScope, "session" | "projectId">, ids: string[]) {
  if (!ids.length) return [];
  const { data, error } = await session.client.from(table).select(summary + ",dataset_id,manifest,result")
    .eq("owner_id", session.id).eq("project_id", projectId).in("id", ids).eq("status", "completed");
  if (error) throw error;
  return data as unknown as (AnalysisRun & { dataset_id: string })[];
}

export async function readAnalysisRun(scope: AnalysisScope, id: string) {
  const { data, error } = await filteredRuns(scope, summary + ",manifest,result").eq("id", id).maybeSingle<AnalysisRun>();
  if (error) throw error;
  return data ? displayStatus(data) : null;
}

const scopeParams = ({ session, projectId, datasetId }: AnalysisScope) => ({ p_owner_id: session.id, p_project_id: projectId, p_dataset_id: datasetId });

export async function beginAnalysis(scope: AnalysisScope, input: AnalysisRunInput) {
  const { data, error } = await writer().rpc("begin_research_analysis", {
    ...scopeParams(scope), p_id: input.id, p_revision: input.revision, p_parameters: input.parameters,
  });
  if (error) throw error;
  return data as "started" | "existing" | "busy" | "invalid" | "conflict" | "not-found";
}

async function finishAnalysis(scope: AnalysisScope, id: string, output: AnalysisWorkerResponse | null) {
  const { data, error } = await writer().rpc("finish_research_analysis", {
    ...scopeParams(scope), p_id: id, p_status: output?.result.status ?? "failed",
    p_manifest: output?.manifest ?? null, p_result: output?.result ?? null,
  });
  if (error) throw error;
  return data === true;
}

export async function executeAnalysis(scope: AnalysisScope, id: string, worker: Worker, job: AnalysisJob, body: Uint8Array) {
  const started = performance.now();
  let output: AnalysisWorkerResponse | null = null;
  try { output = await runAnalysisWorker(worker, job, body); }
  catch { /* The saved run reports worker unavailability. */ }
  try {
    const recorded = await finishAnalysis(scope, id, output);
    if (!recorded || !output) observeServiceFailure("analysis");
    console.info({ event: "etta.analysis", featureVersion: 1, traceId: id, procedure: job.parameters.procedure,
      outcome: recorded ? output?.result.status ?? "failed" : "expired", elapsedMs: Math.round(performance.now() - started) });
  } catch {
    observeServiceFailure("analysis");
    console.warn({ event: "etta.analysis", featureVersion: 1, traceId: id, outcome: "record-unavailable" });
  }
}
