import "server-only";
import { modelBudget } from "@/lib/account-usage";
import { ModelBudgetExceeded } from "@/lib/model-budget";
import type { getSession } from "@/lib/supabase";
import { evidenceWritingModel } from "@/lib/openai-structured";
import { extractSynthesis } from "@/lib/synthesis-provider";
import { synthesisPassageKey, type PassageRef, type SynthesisResponse } from "@/lib/synthesis";
import type { EvidenceResult } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

async function selectedPassages(session: Session, projectId: string, refs: PassageRef[], signal: AbortSignal) {
  const filter = refs.map(({ text_id, passage_no }) => `and(text_id.eq.${text_id},passage_no.eq.${passage_no})`).join(",");
  const { data: passages, error } = await session.client.from("research_evidence_passages")
    .select("source_id,text_id,passage_no,body")
    .eq("project_id", projectId).eq("owner_id", session.id).or(filter).abortSignal(signal);
  if (error) throw error;
  if (passages.length !== refs.length) return null;
  const textIds = [...new Set(passages.map(({ text_id }) => text_id))];
  const sourceIds = [...new Set(passages.map(({ source_id }) => source_id))];
  const [text, sources] = await Promise.all([
    session.client.from("research_source_texts").select("id,locator,kind").eq("project_id", projectId)
      .eq("owner_id", session.id).in("id", textIds).abortSignal(signal),
    session.client.from("research_sources").select("id,title:record->>title").eq("project_id", projectId)
      .eq("owner_id", session.id).in("id", sourceIds).abortSignal(signal),
  ]);
  if (text.error || sources.error) throw text.error ?? sources.error;
  const attachments = new Map(text.data.map((item) => [item.id, item]));
  const titles = new Map(sources.data.map((item) => [item.id, item.title]));
  const byKey = new Map(passages.map((item) => [synthesisPassageKey(item), item]));
  const results: EvidenceResult[] = [];
  for (const ref of refs) {
    const item = byKey.get(synthesisPassageKey(ref));
    if (!item) return null;
    const attachment = attachments.get(item.text_id);
    const title = titles.get(item.source_id);
    if (!attachment || !title) return null;
    results.push({ ...item, title, locator: attachment.locator, kind: attachment.kind });
  }
  return results;
}

export async function synthesiseEvidence(session: Session, projectId: string, query: string, refs: PassageRef[], signal: AbortSignal):
  Promise<SynthesisResponse | "unavailable" | "missing" | "limited"> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return "unavailable";
  const passages = await selectedPassages(session, projectId, refs, signal);
  if (!passages) return "missing";
  signal.throwIfAborted();
  const started = performance.now();
  let outcome = "unavailable";
  let tokens: number | null = null;
  try {
    const result = await extractSynthesis(key, query, passages, signal, modelBudget(session.id, "synthesis", signal));
    tokens = result.tokens;
    outcome = result.groups.length ? "grouped" : "no-match";
    return {
      themes: result.groups, passagesReviewed: passages.length,
      sourcesReviewed: new Set(passages.map(({ source_id }) => source_id)).size,
    };
  } catch (error) {
    const status = error instanceof ModelBudgetExceeded ? "limited" : "unavailable";
    outcome = status;
    return status;
  } finally {
    console.info({ event: "etta.evidence.synthesis", version: 1, model: evidenceWritingModel, outcome,
      passages: passages.length, tokens, elapsedMs: Math.round(performance.now() - started) });
  }
}
