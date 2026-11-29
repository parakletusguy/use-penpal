import "server-only";
import { createHash } from "node:crypto";
import { getSession, writer } from "@/lib/supabase";
import type { DiscoveryRecord, Draft, Project, ReferenceRecord, SavedSource, Verification } from "@/lib/workflow";
import { citedSourceIds, consentVersion } from "@/lib/workflow";
import { getWork, verifyWork } from "@/lib/providers";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
const summaries = "id,title,pathway,mode,updated_at";
const columns = summaries + ",draft,draft_version";

export async function listProjects(session: Session) {
  const { data, error } = await session.client.from("research_projects")
    .select(summaries).eq("owner_id", session.id).order("updated_at", { ascending: false });
  if (error) throw error;
  return data as Omit<Project, "draft" | "draft_version">[];
}

export async function getProject(session: Session, id: string) {
  const { data, error } = await session.client.from("research_projects")
    .select(columns).eq("owner_id", session.id).eq("id", id).maybeSingle();
  if (error) throw error;
  return data as Project | null;
}

export async function ownsProject(session: Session, id: string) {
  const { data, error } = await session.client.from("research_projects")
    .select("id").eq("owner_id", session.id).eq("id", id).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export async function createProject(session: Session, input: Pick<Project, "id" | "title" | "pathway" | "mode">) {
  const { error } = await writer().from("research_projects")
    .insert({ ...input, owner_id: session.id, consent_version: consentVersion });
  if (error?.code === "23505" && await ownsProject(session, input.id)) return;
  if (error) throw error;
}

type SourceRow = {
  id: string;
  record: DiscoveryRecord;
  verification: Verification;
  reference: ReferenceRecord | null;
  verified_at: string | null;
};

const sourceColumns = "id,record,verification,reference,verified_at";

function toSource(row: SourceRow): SavedSource {
  return { ...row.record, id: row.id, verification: row.verification,
    reference: row.reference, verifiedAt: row.verified_at };
}

export async function listSources(session: Session, projectId: string) {
  const { data, error } = await session.client.from("research_sources").select(sourceColumns)
    .eq("owner_id", session.id).eq("project_id", projectId).order("created_at", { ascending: false });
  if (error) throw error;
  return (data as SourceRow[]).map(toSource);
}

async function lookupSource(session: Session, projectId: string, field: "provider_work_id" | "source_key", value: string) {
  const { data, error } = await session.client.from("research_sources").select(sourceColumns)
    .eq("owner_id", session.id).eq("project_id", projectId).eq(field, value).maybeSingle();
  if (error) throw error;
  return data ? toSource(data as SourceRow) : null;
}

export async function saveSource(session: Session, projectId: string, workId: string, signal: AbortSignal) {
  const existing = await lookupSource(session, projectId, "provider_work_id", workId);
  if (existing && existing.verification !== "unavailable") return existing;
  const record = existing ?? await getWork(workId, signal);
  if (!record) return null;

  const sourceKey = createHash("sha256").update(record.doi ? "doi:" + record.doi : "openalex:" + record.workId).digest("hex");
  const duplicate = existing ?? await lookupSource(session, projectId, "source_key", sourceKey);
  if (duplicate && duplicate.verification !== "unavailable") return duplicate;
  const canonicalRecord = duplicate ?? record;
  const result = await verifyWork(canonicalRecord, signal);
  const change = {
    verification: result.status,
    reference: result.reference,
    verified_at: result.status === "verified" ? new Date().toISOString() : null,
  };

  if (duplicate) {
    const { data, error } = await writer().from("research_sources").update(change)
      .eq("owner_id", session.id).eq("project_id", projectId).eq("id", duplicate.id)
      .eq("verification", "unavailable").select(sourceColumns).maybeSingle();
    if (error) throw error;
    return data ? toSource(data as SourceRow) : await lookupSource(session, projectId, "source_key", sourceKey);
  }

  const { data, error } = await writer().from("research_sources").insert({
    ...change, project_id: projectId, owner_id: session.id, provider_work_id: record.workId,
    source_key: sourceKey, record,
  }).select(sourceColumns).single();
  if (error?.code === "23505") {
    return await lookupSource(session, projectId, "provider_work_id", workId) ??
      await lookupSource(session, projectId, "source_key", sourceKey);
  }
  if (error) throw error;
  return toSource(data as SourceRow);
}

export async function updateDraft(session: Session, projectId: string, document: Draft, version: number) {
  const ids = citedSourceIds(document);
  if (ids.length) {
    const { data, error } = await session.client.from("research_sources").select("id")
      .eq("owner_id", session.id).eq("project_id", projectId).eq("verification", "verified").in("id", ids);
    if (error) throw error;
    if (data.length !== ids.length) return "invalid-source";
  }

  const { data, error } = await writer().from("research_projects").update({
    draft: document, draft_version: version + 1, updated_at: new Date().toISOString(),
  }).eq("owner_id", session.id).eq("id", projectId).eq("draft_version", version)
    .select("draft_version").maybeSingle();
  if (error) throw error;
  return data ? version + 1 : "conflict";
}
