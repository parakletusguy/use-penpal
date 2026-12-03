import "server-only";
import type { getSession } from "@/lib/supabase";
import type { EvidencePassage, EvidenceResult } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

export async function findEvidence(session: Session, projectId: string, query: string) {
  const { data, error } = await session.client.rpc("find_research_evidence", {
    p_project_id: projectId, p_query: query,
  });
  if (error) throw error;
  return data as EvidenceResult[];
}

export async function readEvidencePassage(session: Session, projectId: string, sourceId: string, textId: string, passage: number) {
  const { data, error } = await session.client.from("research_evidence_passages")
    .select("text_id,passage_no,body")
    .eq("owner_id", session.id).eq("project_id", projectId).eq("source_id", sourceId)
    .eq("text_id", textId).eq("passage_no", passage).maybeSingle<EvidencePassage>();
  if (error) throw error;
  return data;
}
