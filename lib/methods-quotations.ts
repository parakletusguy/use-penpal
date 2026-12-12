import "server-only";
import { createHash } from "node:crypto";
import { quoteKey, readQuoteSpan, type MethodsQualitative, type QualitativePreviews } from "@/lib/methods-qualitative";
import type { getSession } from "@/lib/supabase";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type Passage = { source_id: string; text_id: string; passage_no: number };
const passageKey = ({ source_id, text_id, passage_no }: Passage) => [source_id, text_id, passage_no].join(":");

export const qualitativeQuotes = (qualitative?: MethodsQualitative) => qualitative?.codes.flatMap(({ quotes }) => quotes) ?? [];

export async function resolveMethodsQuotes(session: Session, projectId: string, qualitative?: MethodsQualitative): Promise<QualitativePreviews> {
  const quotes = qualitativeQuotes(qualitative);
  if (!quotes.length) return {};
  const passages = new Map(quotes.map((quote) => [passageKey(quote), quote]));
  const filter = Array.from(passages.values(), ({ source_id, text_id, passage_no }) =>
    `and(source_id.eq.${source_id},text_id.eq.${text_id},passage_no.eq.${passage_no})`).join(",");
  const { data, error } = await session.client.from("research_evidence_passages")
    .select("source_id,text_id,passage_no,body").eq("project_id", projectId).eq("owner_id", session.id).or(filter);
  if (error) throw error;
  const bodies = new Map((data as Array<Passage & { body: string }>).map((passage) => [passageKey(passage), passage.body]));
  return Object.fromEntries(quotes.flatMap((quote) => {
    const body = bodies.get(passageKey(quote));
    const text = body && readQuoteSpan(body, quote.start, quote.end);
    return text && createHash("sha256").update(text).digest("hex") === quote.digest ? [[quoteKey(quote), text]] : [];
  }));
}
