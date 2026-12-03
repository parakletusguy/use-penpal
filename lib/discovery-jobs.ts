import "server-only";
import { after } from "next/server";
import { searchWorks } from "@/lib/providers";
import { getSession, writer } from "@/lib/supabase";
import { searchInput, type DiscoveryRecord, type SearchInput } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type Status = "queued" | "running" | "succeeded" | "failed" | "cancelled";
type ErrorCode = "discovery_provider_unavailable" | "discovery_attempt_expired";
type JobRow = {
  id: string;
  owner_id: string;
  project_id: string;
  input: SearchInput;
  status: Status;
  attempt: number;
  results: DiscoveryRecord[] | null;
  error_code: ErrorCode | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
};

export const maxDiscoveryAttempts = 3;
const jobDeadline = () => new Date(Date.now() + 30_000).toISOString();
const activeStatuses = ["queued", "running"] as const;
const table = "research_discovery_jobs";

function isActive(job: JobRow) {
  return job.status === "queued" || job.status === "running";
}

function sameInput(stored: SearchInput, input: SearchInput) {
  return stored.query === input.query && stored.year === input.year &&
    stored.access === input.access && stored.publication === input.publication;
}

export function discoveryJobResponse(job: JobRow) {
  return {
    id: job.id,
    projectId: job.project_id,
    input: job.input,
    status: job.status,
    attempt: job.attempt,
    results: job.results,
    errorCode: job.error_code,
    retryable: job.status === "failed" && job.attempt < maxDiscoveryAttempts,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
  };
}

export type DiscoveryJob = ReturnType<typeof discoveryJobResponse>;

async function readJob(session: Session, id: string) {
  const { data, error } = await session.client.from(table).select("*")
    .eq("id", id).eq("owner_id", session.id).maybeSingle<JobRow>();
  if (error) throw error;
  return data;
}

async function expireJob(session: Session, job: JobRow) {
  const now = new Date();
  if (!isActive(job) || Date.parse(job.expires_at) > now.getTime()) return job;
  const timestamp = now.toISOString();
  const { data, error } = await writer().from(table)
    .update({ status: "failed", error_code: "discovery_attempt_expired", updated_at: timestamp })
    .eq("id", job.id).eq("owner_id", session.id).eq("attempt", job.attempt)
    .in("status", activeStatuses).lte("expires_at", timestamp).select().maybeSingle<JobRow>();
  if (error) throw error;
  return data ?? readJob(session, job.id);
}

export async function getDiscoveryJob(session: Session, id: string) {
  const job = await readJob(session, id);
  return job ? expireJob(session, job) : null;
}

export async function getLatestDiscoveryJob(session: Session, projectId: string) {
  const { data, error } = await session.client.from(table).select("*").eq("owner_id", session.id)
    .eq("project_id", projectId).order("created_at", { ascending: false })
    .order("id", { ascending: false }).limit(1).maybeSingle<JobRow>();
  if (error) throw error;
  return data ? expireJob(session, data) : null;
}

function scheduleDiscovery(job: JobRow) {
  if (job.status !== "queued") return;
  after(async () => {
    try {
      await runDiscovery(job);
    } catch {
      console.warn("Could not record discovery progress", { traceId: job.id, attempt: job.attempt });
    }
  });
}

export async function createDiscoveryJob(session: Session, projectId: string, id: string, input: SearchInput) {
  const { data, error } = await writer().from(table).insert({
    id, project_id: projectId, owner_id: session.id, input, expires_at: jobDeadline(),
  }).select().single<JobRow>();
  if (error && error.code !== "23505") throw error;
  const job = data ?? await getDiscoveryJob(session, id);
  if (!job || job.project_id !== projectId || !sameInput(job.input, input)) return null;
  scheduleDiscovery(job);
  return job;
}

export async function updateDiscoveryJob(session: Session, id: string, action: "cancel" | "retry", attempt: number) {
  const job = await getDiscoveryJob(session, id);
  if (!job || job.attempt !== attempt) return job;
  const now = new Date().toISOString();
  const target = writer().from(table);
  if (action === "cancel" && isActive(job)) {
    const { data, error } = await target.update({ status: "cancelled", updated_at: now })
      .eq("id", id).eq("owner_id", session.id).eq("attempt", attempt).in("status", activeStatuses)
      .select().maybeSingle<JobRow>();
    if (error) throw error;
    return data ?? getDiscoveryJob(session, id);
  }
  if (action === "retry" && job.status === "failed" && attempt < maxDiscoveryAttempts) {
    const { data, error } = await target.update({
      status: "queued", attempt: attempt + 1, error_code: null, expires_at: jobDeadline(), updated_at: now,
    }).eq("id", id).eq("owner_id", session.id).eq("attempt", attempt).eq("status", "failed")
      .select().maybeSingle<JobRow>();
    if (error) throw error;
    if (data) scheduleDiscovery(data);
    return data ?? getDiscoveryJob(session, id);
  }
  return job;
}

async function runDiscovery(job: JobRow) {
  const now = new Date().toISOString();
  const admin = writer();
  const { data: claimed, error: claimError } = await admin.from(table)
    .update({ status: "running", updated_at: now })
    .eq("id", job.id).eq("owner_id", job.owner_id).eq("attempt", job.attempt)
    .eq("status", "queued").gt("expires_at", now).select().maybeSingle<JobRow>();
  if (claimError) throw claimError;
  if (!claimed) return;

  let results: DiscoveryRecord[] | null = null;
  try {
    results = await searchWorks(searchInput.parse(claimed.input));
  } catch {
    console.warn("Discovery search failed", {
      code: "discovery_provider_unavailable", traceId: job.id, attempt: job.attempt,
    });
  }
  const finishedAt = new Date().toISOString();
  const { error } = await admin.from(table).update({
    status: results ? "succeeded" : "failed",
    results,
    error_code: results ? null : "discovery_provider_unavailable",
    updated_at: finishedAt,
  }).eq("id", job.id).eq("owner_id", job.owner_id).eq("attempt", job.attempt)
    .eq("status", "running").gt("expires_at", finishedAt);
  if (error) throw error;
}
