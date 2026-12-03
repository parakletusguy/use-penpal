import "server-only";
import { searchWorks, type OpenAlexUsage } from "@/lib/providers";
import { writer } from "@/lib/supabase";
import type { SearchInput } from "@/lib/workflow";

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

export async function executeDiscoverySearch(input: SearchInput, trace: Trace, signal?: AbortSignal) {
  const startedAt = performance.now();
  const usage: OpenAlexUsage = { httpStatus: 0, credits: null };
  let outcome = "failed";
  let resultCount: number | null = null;
  try {
    const records = await searchWorks(input, signal, (reported) => Object.assign(usage, reported));
    outcome = "succeeded";
    resultCount = records.length;
    return records;
  } finally {
    console.info({
      event: "etta.discovery",
      version: 1,
      ...trace,
      provider: "openalex",
      outcome: signal?.aborted ? "aborted" : outcome,
      elapsedMs: Math.round(performance.now() - startedAt),
      httpStatus: usage.httpStatus || null,
      providerCredits: usage.credits,
      resultCount,
    });
  }
}
