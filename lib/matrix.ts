import "server-only";
import { modelBudget } from "@/lib/account-usage";
import { ModelBudgetExceeded } from "@/lib/model-budget";
import { matrixExtractionLimit, type MatrixEdit, type MatrixEntry, type MatrixField, type MatrixSuggestionResponse } from "@/lib/matrix-fields";
import { extractMatrixQuote } from "@/lib/matrix-extraction-provider";
import { evidenceWritingModel } from "@/lib/openai-structured";
import { readSourceTexts } from "@/lib/source-texts";
import { writer, type getSession } from "@/lib/supabase";
import type { EvidencePassage } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
const table = "research_matrix_fields";
// The composite foreign keys tie both joins to the same source, project and owner.
const columns = "source_id,field,status,detail,text_id,passage_no,version,passage:research_evidence_passages(attachment:research_source_texts(locator))";
type MatrixRow = Omit<MatrixEntry, "locator"> & {
  passage: { attachment: { locator: string } | null } | null;
};

function matrixEntry({ passage, ...entry }: MatrixRow): MatrixEntry {
  return { ...entry, locator: passage?.attachment?.locator ?? null };
}

export async function readMatrix(session: Session, projectId: string) {
  const entries: MatrixEntry[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await session.client.from(table).select(columns)
      .eq("owner_id", session.id).eq("project_id", projectId)
      .order("source_id").order("field").range(offset, offset + pageSize - 1)
      .overrideTypes<MatrixRow[], { merge: false }>();
    if (error) throw error;
    entries.push(...data.map(matrixEntry));
    if (data.length < pageSize) return entries;
  }
}

export async function saveMatrixField(session: Session, projectId: string, input: MatrixEdit) {
  const { sourceId, field, status, detail, passage, version } = input;
  const record = { status, detail, text_id: passage?.text_id ?? null, passage_no: passage?.passage_no ?? null, version: version + 1 };
  const columnsForOwner = { owner_id: session.id, project_id: projectId, source_id: sourceId, field };
  const target = writer().from(table);
  const mutation = version === 0
    ? target.insert({ ...columnsForOwner, ...record })
    : target.update(record).match({ ...columnsForOwner, version });
  const { data, error } = await mutation.select(columns).maybeSingle<MatrixRow>();
  if (error?.code === "23505") return "changed" as const;
  if (error?.code === "23503") return "invalid-evidence" as const;
  if (error) throw error;
  return data ? matrixEntry(data) : "changed";
}

const fieldTerms: Record<MatrixField, string> = {
  aims: "aim | objective | purpose | question",
  context: "setting | location | region | district | country",
  methods: "method | design | regression | interview | survey | analytic",
  sample: "sample | participant | recruit | respondents | households",
  findings: "result | findings | reported | found | effect",
  limitations: "limitation | caution | bias | generalisability | generalizability",
  relevance: "implication | recommendation | significance | relevance",
};

async function extractionPassages(session: Session, projectId: string, sourceId: string, field: MatrixField, signal: AbortSignal) {
  const base = () => session.client.from("research_evidence_passages").select("text_id,passage_no,body")
    .eq("owner_id", session.id).eq("project_id", projectId).eq("source_id", sourceId)
    .order("text_id").order("passage_no").limit(matrixExtractionLimit).abortSignal(signal);
  const [initial, relevant, texts] = await Promise.all([
    base(), base().textSearch("terms", fieldTerms[field], { config: "english" }),
    readSourceTexts(session, projectId, sourceId),
  ]);
  if (initial.error) throw initial.error;
  if (relevant.error) throw relevant.error;
  const locations = new Map(texts.map((text) => [text.id, text]));
  const combined = [...initial.data.slice(0, 4), ...relevant.data, ...initial.data] as EvidencePassage[];
  const unique = new Map(combined.map((passage) => [passage.text_id + ":" + passage.passage_no, passage]));
  return [...unique.values()].flatMap((passage) => {
    const location = locations.get(passage.text_id);
    return location ? [{ ...passage, locator: location.locator, kind: location.kind }] : [];
  }).slice(0, matrixExtractionLimit);
}

export async function suggestMatrixField(session: Session, projectId: string, sourceId: string, field: MatrixField, signal: AbortSignal):
  Promise<MatrixSuggestionResponse | "unavailable" | "limited"> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return "unavailable";
  const passages = await extractionPassages(session, projectId, sourceId, field, signal);
  if (!passages.length) return { suggestion: null, passagesReviewed: 0 };
  signal.throwIfAborted();
  const started = performance.now();
  let tokens: number | null = null;
  let outcome = "unavailable";
  try {
    const result = await extractMatrixQuote(key, field, passages.map(({ body }) => body), signal, modelBudget(session.id, "matrix-extraction", signal));
    tokens = result.tokens;
    const quote = result.excerpt;
    outcome = quote ? "suggested" : "no-match";
    if (!quote) return { suggestion: null, passagesReviewed: passages.length };
    const { text_id, passage_no, locator, kind } = passages[quote.index];
    return { suggestion: { excerpt: quote.quote, text_id, passage_no, locator, kind }, passagesReviewed: passages.length };
  } catch (error) {
    const status = error instanceof ModelBudgetExceeded ? "limited" : "unavailable";
    outcome = status;
    return status;
  } finally {
    console.info({
      event: "etta.matrix.extract", version: 1, model: evidenceWritingModel, outcome,
      passages: passages.length, tokens, elapsedMs: Math.round(performance.now() - started),
    });
  }
}
