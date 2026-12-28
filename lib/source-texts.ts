import "server-only";
import { readSourcePages } from "@/lib/repository";
import { getSession, writer } from "@/lib/supabase";
import type { SourceTextInput, SourceTextSummary } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
const table = "research_source_texts";
const summaryColumns = "id,kind,locator,origin,file_name,origin_url,rights_basis,rights_note,created_at";

export async function ownsSource(session: Session, projectId: string, sourceId: string) {
  const { data, error } = await session.client.from("research_sources").select("id")
    .eq("owner_id", session.id).eq("project_id", projectId).eq("id", sourceId).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export async function readSourceTexts(session: Session, projectId: string, sourceId: string) {
  return readSourcePages<SourceTextSummary>(undefined, row => row.id, (_, from, to) =>
    session.client.from(table).select(summaryColumns, { count: "exact" })
      .eq("owner_id", session.id).eq("project_id", projectId).eq("source_id", sourceId)
      .order("created_at", { ascending: false }).order("id").range(from, to)
      .overrideTypes<SourceTextSummary[], { merge: false }>());
}

export async function readSourceText(session: Session, projectId: string, sourceId: string, id: string) {
  const { data, error } = await session.client.from(table).select(summaryColumns + ",body")
    .eq("owner_id", session.id).eq("project_id", projectId).eq("source_id", sourceId).eq("id", id).maybeSingle();
  if (error) throw error;
  return data as (SourceTextSummary & { body: string }) | null;
}

export async function addSourceText(session: Session, projectId: string, sourceId: string, input: SourceTextInput) {
  const record = {
    id: input.id, kind: input.kind, locator: input.locator, body: input.body,
    origin: input.origin.kind, file_name: input.origin.kind === "text-file" ? input.origin.fileName : null,
    origin_url: input.originUrl, rights_basis: input.rightsBasis, rights_note: input.rightsNote,
    attestation: input.attestation,
  };
  const { data, error } = await writer().from(table).insert({
    ...record, owner_id: session.id, project_id: projectId, source_id: sourceId,
  }).select(summaryColumns).single();
  if (error?.code === "23505") {
    const existing = await readSourceText(session, projectId, sourceId, input.id);
    if (!existing) return null;
    const { body, ...summary } = existing;
    if (body !== input.body || summaryColumns.split(",").some((column) => {
      if (column === "created_at") return false;
      const key = column as Exclude<keyof SourceTextSummary, "created_at">;
      return summary[key] !== record[key];
    })) return null;
    return summary;
  }
  if (error) throw error;
  return data as SourceTextSummary;
}

export async function deleteSourceText(session: Session, projectId: string, sourceId: string, id: string) {
  // Never fall back to direct deletion when the marker migration is unavailable.
  const { data, error } = await writer().rpc("delete_research_source_text", {
    p_owner_id: session.id, p_project_id: projectId, p_source_id: sourceId, p_text_id: id,
  });
  if (error || data !== true) throw error ?? new Error("Evidence removal could not be confirmed.");
}
