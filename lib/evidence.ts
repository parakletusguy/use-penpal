import "server-only";
import { markModelFailure } from "@/lib/etta-run";
import { modelBudget } from "@/lib/account-usage";
import { ModelBudgetExceeded } from "@/lib/model-budget";
import { writer, type getSession } from "@/lib/supabase";
import { embeddingModel, requestEmbeddings } from "@/lib/embedding-provider";
import type { EvidencePassage, EvidenceResult, MeaningCoverage } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

export async function findEvidence(session: Session, projectId: string, query: string, sourceId?: string) {
  const { data, error } = await session.client.rpc("find_research_evidence", {
    p_project_id: projectId, p_query: query, ...(sourceId && { p_source_id: sourceId }),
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

const batchSize = 24;

export async function searchEvidenceByMeaning(session: Session, projectId: string, query: string, signal: AbortSignal) {
  const key = process.env.OPENAI_API_KEY;
  let coverage: MeaningCoverage = "unavailable";
  let results: EvidenceResult[] = [];
  if (!key) return { coverage, results };
  const started = performance.now();
  let tokens: number | null = null;
  let indexed = 0;
  try {
    const { data: missing, error } = await session.client.from("research_evidence_passages")
      .select("text_id,passage_no,body")
      .eq("owner_id", session.id).eq("project_id", projectId)
      .or("embedding_model.is.null,embedding_model.neq." + embeddingModel)
      .order("text_id").order("passage_no").limit(batchSize + 1);
    if (error) throw error;
    if (!missing.length) {
      const existing = await session.client.from("research_evidence_passages").select("text_id")
        .eq("owner_id", session.id).eq("project_id", projectId).limit(1);
      if (existing.error) throw existing.error;
      if (!existing.data.length) return { coverage: "complete" as const, results };
    }
    signal.throwIfAborted();
    const admin = writer();
    const passages = (missing as EvidencePassage[]).slice(0, batchSize);
    const generated = await requestEmbeddings(key, [query, ...passages.map(({ body }) => body)], signal, modelBudget(session.id, "evidence-search", signal));
    signal.throwIfAborted();
    tokens = generated.tokens;
    const [embedding, ...vectors] = generated.vectors;
    if (passages.length) {
      const stored = await admin.rpc("record_research_evidence_embeddings", {
        p_project_id: projectId, p_owner_id: session.id, p_model: embeddingModel,
        p_passages: passages.map(({ text_id, passage_no }, index) => ({ text_id, passage_no, embedding: vectors[index] })),
      });
      if (stored.error) throw stored.error;
      indexed = passages.length;
    }
    signal.throwIfAborted();
    const matched = await session.client.rpc("find_research_evidence_by_meaning", {
      p_project_id: projectId, p_model: embeddingModel, p_embedding: embedding,
    });
    if (matched.error) throw matched.error;
    results = matched.data as EvidenceResult[];
    coverage = missing.length > batchSize ? "partial" : "complete";
  } catch (error) {
    if (!(error instanceof ModelBudgetExceeded)) markModelFailure();
    coverage = error instanceof ModelBudgetExceeded ? "limited" : "unavailable";
  } finally {
    console.info({ event: "etta.evidence.meaning", model: embeddingModel, coverage, indexed, tokens,
      elapsedMs: Math.round(performance.now() - started) });
  }
  return { coverage, results };
}
