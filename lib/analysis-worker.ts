import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { AnalysisJob } from "@/lib/analysis-job";
import { analysisWorkerResponse } from "@/lib/analysis-run";
import { matchesJamoviJob } from "@/lib/jamovi-result";

const responseLimit = 6 * 1024 * 1024;
export function analysisWorkerConfig(engine?: "jamovi") {
  const jamovi = engine === "jamovi";
  const url = URL.parse((jamovi ? process.env.PENPAL_JAMOVI_WORKER_URL : process.env.PENPAL_ANALYSIS_WORKER_URL) ?? "");
  const token = jamovi ? process.env.PENPAL_JAMOVI_WORKER_TOKEN : process.env.PENPAL_ANALYSIS_WORKER_TOKEN;
  const runnerHash = jamovi ? process.env.PENPAL_JAMOVI_RUNNER_SHA256 : process.env.PENPAL_ANALYSIS_RUNNER_SHA256;
  if (!url || url.username || url.password || url.hash || url.search || !token || !/^[A-Za-z0-9_-]{32,128}$/.test(token)
    || !runnerHash || !/^[a-f0-9]{64}$/.test(runnerHash)) return null;
  const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    && process.env.VERCEL !== "1";
  return url.protocol === "https:" || loopback ? { url, token, runnerHash, engine } : null;
}

type Configuration = NonNullable<ReturnType<typeof analysisWorkerConfig>>;

// Only advertise an engine when the exact replay script can ship with its results.
export async function jamoviWorkerConfig() {
  const config = analysisWorkerConfig("jamovi");
  if (!config) return null;
  try {
    const script = await readFile(join(process.cwd(), "workers", "analysis", "runner.R"));
    return createHash("sha256").update(script).digest("hex") === config.runnerHash ? config : null;
  } catch { return null; }
}

async function readWorkerResponse(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing analysis response.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let input = "";
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > responseLimit) { await reader.cancel(); throw new Error("Analysis response exceeds the limit."); }
      input += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(input + decoder.decode()) as unknown;
  } finally { reader.releaseLock(); }
}

export async function runAnalysisWorker(config: Configuration, job: AnalysisJob, body: Uint8Array) {
  if (config.engine !== job.parameters.engine) throw new Error("Analysis engine mismatch.");
  const response = await fetch(config.url, { method: "POST", cache: "no-store", redirect: "error",
    headers: { Authorization: "Bearer " + config.token, "Content-Type": "application/json" }, body: Uint8Array.from(body),
    signal: AbortSignal.timeout(33_000) });
  if (!response.ok) { await response.body?.cancel(); throw new Error("Analysis worker is unavailable."); }
  const validated = analysisWorkerResponse.parse(await readWorkerResponse(response));
  const { manifest, result } = validated;
  const { procedure } = job.parameters;
  const inference = procedure !== "descriptive" && procedure !== "frequency" && procedure !== "chi-square" && procedure !== "anova";
  const parameters = { ...job.parameters, ...(inference ? { alternative: "two-sided", confidenceLevel: .95 } : {}),
    ...(procedure === "chi-square" ? { continuityCorrection: false } : {}) };
  const jamovi = job.parameters.engine === "jamovi";
  if (jamovi !== ("jmv" in manifest.packages) || jamovi !== (manifest.runnerVersion === "jamovi-1.0.0") ||
      (jamovi && !matchesJamoviJob(job, validated))) throw new Error("Unexpected jamovi response.");
  if (manifest.runnerSha256 !== config.runnerHash || manifest.inputSha256 !== createHash("sha256").update(body).digest("hex")
    || !isDeepStrictEqual(manifest.dataset, job.dataset) || !isDeepStrictEqual(manifest.columns, job.columns)
    || !isDeepStrictEqual(manifest.parameters, parameters) || result.procedure !== procedure || result.counts.totalRows !== job.rows.length) {
    throw new Error("The run manifest could not be verified against the submitted job.");
  }
  return validated;
}
