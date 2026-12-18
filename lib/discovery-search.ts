import "server-only";
import { mergeDiscoveryRecords, searchCrossref, searchWorks, type OpenAlexUsage } from "@/lib/providers";
import { observeServiceFailure } from "@/lib/service-monitor";
import { writer } from "@/lib/supabase";
import { hasOpenAlexOnlyFilters, searchesCrossref, type DiscoveryCoverage, type DiscoveryRecord, type SearchInput } from "@/lib/workflow";

export const dailyLimitMessage = "You’ve reached your daily search and DOI lookup limit. It resets at midnight UTC.";

export function discoveryAttemptLimit() {
  const limit = Number(process.env.ETTA_DISCOVERY_DAILY_ATTEMPTS ?? 30);
  if (!Number.isInteger(limit) || limit < 1 || limit > 2_147_483_647) {
    throw new Error("Invalid daily discovery limit.");
  }
  return limit;
}

export function discoveryRetryAfter(now = new Date()) {
  const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((nextDay - now.getTime()) / 1000));
}

export async function reserveDiscoveryAttempt(ownerId: string) {
  const { data, error } = await writer().rpc("reserve_discovery_attempt", {
    p_owner_id: ownerId,
    p_limit: discoveryAttemptLimit(),
  });
  if (error) throw error;
  return data === true;
}

type Trace = { traceId: string; attempt: number };

export function logDiscoveryQuota(trace: Trace) {
  console.info({ event: "etta.discovery", version: 1, ...trace, outcome: "quota_exhausted" });
}

async function searchProvider(
  provider: keyof DiscoveryCoverage, trace: Trace, signal: AbortSignal | undefined,
  search: (report: (usage: OpenAlexUsage) => void) => Promise<DiscoveryRecord[]>,
) {
  const startedAt = performance.now();
  const usage: OpenAlexUsage = { httpStatus: 0, credits: null };
  let outcome = "failed";
  let resultCount: number | null = null;
  try {
    const records = await search((reported) => Object.assign(usage, reported));
    outcome = "succeeded";
    resultCount = records.length;
    return records;
  } catch {
    return null;
  } finally {
    if (outcome === "failed" && !signal?.aborted) observeServiceFailure(provider);
    console.info({
      event: "etta.discovery",
      version: 1,
      ...trace,
      provider,
      outcome: signal?.aborted ? "aborted" : outcome,
      elapsedMs: Math.round(performance.now() - startedAt),
      httpStatus: usage.httpStatus || null,
      providerCredits: usage.credits,
      resultCount,
    });
  }
}

export async function executeDiscoverySearch(input: SearchInput, trace: Trace, signal?: AbortSignal) {
  const queryCrossref = searchesCrossref(input);
  const [openAlex, crossref] = await Promise.all([
    searchProvider("openalex", trace, signal, (report) => searchWorks(input, signal, report)),
    queryCrossref
      ? searchProvider("crossref", trace, signal, (report) =>
        searchCrossref(input, signal, (httpStatus) => report({ httpStatus, credits: null })))
      : null,
  ]);
  const coverage: DiscoveryCoverage = {
    openalex: openAlex ? "searched" : "unavailable",
    crossref: queryCrossref ? crossref ? "searched" : "unavailable" :
      input.includeCrossref && input.access === "abstract" && !hasOpenAlexOnlyFilters(input) ? "abstract-filter" : "not-selected",
  };
  return {
    results: openAlex || crossref ? mergeDiscoveryRecords(openAlex ?? [], crossref ?? []) : null,
    coverage,
  };
}
