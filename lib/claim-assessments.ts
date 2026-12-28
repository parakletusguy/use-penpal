import "server-only";
import { modelBudget } from "@/lib/account-usage";
import { ModelBudgetExceeded } from "@/lib/model-budget";
import { assessClaimEvidence } from "@/lib/claim-provider";
import { claimAssessmentVersion, metadataOnlyConsent, readClaimSpan, type ClaimAssessment, type ClaimAssessmentInput, type ClaimReviewInput, type PriorClaim } from "@/lib/claims";
import { readEvidencePassage } from "@/lib/evidence";
import { evidenceWritingModel } from "@/lib/openai-structured";
import { getProject, getSavedSource, readSourcePages } from "@/lib/repository";
import { readSourceTexts } from "@/lib/source-texts";
import { writer, type getSession } from "@/lib/supabase";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
const table = "research_claim_assessments";
const columns = "id,source_id,draft_version,paragraph_no,span_start,span_end,claim,text_id,passage_no,evidence_access,status,rationale,excerpt,model,assessment_version,reviewer_status,reviewer_note,review_version,created_at";

export async function listClaimAssessments(session: Session, projectId: string, { draftVersion, limit = 50 }: { draftVersion?: number; limit?: number } = {}) {
  return readSourcePages<ClaimAssessment>(undefined, row => row.id, (_, from, to) => {
    const query = session.client.from(table).select(columns, { count: "exact" })
      .eq("project_id", projectId).eq("owner_id", session.id);
    const filtered = draftVersion === undefined ? query : query.eq("draft_version", draftVersion);
    return filtered.order("created_at", { ascending: false }).order("id").range(from, to)
      .overrideTypes<ClaimAssessment[], { merge: false }>();
  }, limit);
}

// Earlier checks are only leads for review. Bound both searches independently of current checks.
export async function earlierClaimChecks(session: Session, projectId: string, version: number, cited: string[], limit: number) {
  async function load(ids: string[], after?: number) {
    const rows: PriorClaim[] = [];
    for (let offset = 0; offset < ids.length && rows.length <= limit; offset += 80) {
      const batch = ids.slice(offset, offset + 80);
      const matches = await readSourcePages<PriorClaim>(undefined, row => row.id, (_, from, to) => {
        const query = session.client.from(table)
          .select("id,source_id,draft_version,claim,text_id,passage_no,evidence_access,reviewer_status,review_version", { count: "exact" })
          .eq("owner_id", session.id).eq("project_id", projectId).lt("draft_version", version).in("source_id", batch);
        const filtered = after === undefined ? query.eq("reviewer_status", "unsupported")
          : query.gt("draft_version", after).eq("reviewer_status", "supported");
        return filtered.order("draft_version", { ascending: false })
          .order("created_at", { ascending: false }).order("id").range(from, to)
          .overrideTypes<PriorClaim[], { merge: false }>();
      }, limit + 1 - rows.length);
      rows.push(...matches);
    }
    return rows;
  }

  const warnings = version > 0 ? await load(cited) : [];
  const earlier = warnings.slice(0, limit);
  // An intervening revision may already have checked the wording again.
  const oldest = Math.min(...earlier.map(check => check.draft_version));
  const rechecks = oldest < version - 1
    ? await load([...new Set(earlier.map(check => check.source_id))], oldest) : [];
  return { earlier, rechecks: rechecks.slice(0, limit), limited: warnings.length > limit || rechecks.length > limit };
}

async function existingAssessment(session: Session, projectId: string, id: string) {
  const { data, error } = await session.client.from(table).select(columns)
    .eq("project_id", projectId).eq("owner_id", session.id).eq("id", id).maybeSingle<ClaimAssessment>();
  if (error) throw error;
  return data;
}

function sameRequest(record: ClaimAssessment, input: ClaimAssessmentInput) {
  return (input.consent !== metadataOnlyConsent || record.evidence_access === "metadata-only") &&
    record.source_id === input.sourceId && record.draft_version === input.draftVersion &&
    record.paragraph_no === input.span.paragraph && record.span_start === input.span.from && record.span_end === input.span.to &&
    record.text_id === (input.passage?.text_id ?? null) && record.passage_no === (input.passage?.passage_no ?? null);
}

export async function checkClaim(session: Session, projectId: string, input: ClaimAssessmentInput, signal: AbortSignal) {
  const known = await existingAssessment(session, projectId, input.id);
  if (known) return sameRequest(known, input) ? known : "stale" as const;
  const [project, source] = await Promise.all([
    getProject(session, projectId), getSavedSource(session, projectId, input.sourceId),
  ]);
  if (!project || !source) return "missing" as const;
  if (project.draft_version !== input.draftVersion) return "stale" as const;
  const claim = readClaimSpan(project.draft, input.span);
  if (!claim?.sources.includes(input.sourceId)) return "invalid" as const;

  // A stale editor must never turn a local "not assessed" save into a provider request.
  if (input.consent === metadataOnlyConsent && (input.passage || source.abstract?.trim())) return "stale" as const;
  let body = source.abstract;
  let access: ClaimAssessment["evidence_access"] = body?.trim() ? "abstract" : "metadata-only";
  if (input.passage) {
    const [passage, texts] = await Promise.all([
      readEvidencePassage(session, projectId, input.sourceId, input.passage.text_id, input.passage.passage_no),
      readSourceTexts(session, projectId, input.sourceId),
    ]);
    const attachment = texts.find(({ id }) => id === input.passage?.text_id);
    if (!passage || !attachment) return "invalid-evidence" as const;
    body = passage.body;
    access = attachment.kind;
  }
  let assessment: Pick<ClaimAssessment, "status" | "rationale" | "excerpt" | "model"> = {
    status: "not-assessed", rationale: "This saved source has bibliographic metadata available. Attach readable evidence to check claim support.",
    excerpt: null, model: null,
  };
  if (body?.trim()) {
    const key = process.env.OPENAI_API_KEY;
    if (!key) return "unavailable" as const;
    signal.throwIfAborted();
    const started = performance.now();
    try {
      const result = await assessClaimEvidence(key, claim.text, body, access, signal, modelBudget(session.id, "claim-check", signal));
      assessment = { status: result.status, rationale: result.rationale, excerpt: result.excerpt, model: evidenceWritingModel };
      console.info({ event: "etta.claim.assess", version: 1, model: evidenceWritingModel, outcome: result.status,
        tokens: result.tokens, elapsedMs: Math.round(performance.now() - started) });
    } catch (error) {
      const outcome = error instanceof ModelBudgetExceeded ? "limited" : "unavailable";
      console.info({ event: "etta.claim.assess", version: 1, model: evidenceWritingModel, outcome,
        elapsedMs: Math.round(performance.now() - started) });
      return outcome;
    }
  }
  signal.throwIfAborted();
  const { data, error } = await writer().from(table).insert({
    ...assessment, id: input.id, owner_id: session.id, project_id: projectId, source_id: input.sourceId,
    draft_version: input.draftVersion, paragraph_no: input.span.paragraph, span_start: input.span.from, span_end: input.span.to,
    text_id: input.passage?.text_id ?? null, passage_no: input.passage?.passage_no ?? null, claim: claim.text,
    evidence_access: access, assessment_version: claimAssessmentVersion,
  }).select(columns).single<ClaimAssessment>();
  if (error?.code === "23503") return "invalid-evidence" as const;
  if (error?.code === "23505") {
    const existing = await existingAssessment(session, projectId, input.id);
    return existing && sameRequest(existing, input) ? existing : "stale" as const;
  }
  if (error) throw error;
  return data;
}

export async function correctClaimReview(session: Session, projectId: string, input: ClaimReviewInput) {
  const previous = await existingAssessment(session, projectId, input.id);
  if (!previous) return "missing" as const;
  if (previous.evidence_access === "metadata-only" && (input.status === "supported" || input.status === "partial")) {
    return "invalid-evidence" as const;
  }
  const { data, error } = await writer().from(table).update({
    reviewer_status: input.status, reviewer_note: input.note, reviewed_at: new Date().toISOString(), review_version: input.version + 1,
  }).eq("project_id", projectId).eq("owner_id", session.id).eq("id", input.id).eq("review_version", input.version)
    .select(columns).maybeSingle<ClaimAssessment>();
  if (error) throw error;
  return data ?? "stale";
}
