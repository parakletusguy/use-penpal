import "server-only";
import { createHash } from "node:crypto";
import { readManuscriptRuns } from "@/lib/analysis-run-store";
import { reviewReportedResults } from "@/lib/review-results";
import { readDoiChecks } from "@/lib/citation-links";
import type { DoiCheck } from "@/lib/citation-audit";
import { groupReassessments } from "@/lib/claim-reassessment";
import { earlierClaimChecks, listClaimAssessments, requiredReassessments } from "@/lib/claim-assessments";
import { normalizeManuscript } from "@/lib/manuscript-export";
import { reviewManuscript } from "@/lib/manuscript-review";
import { listCitedSources } from "@/lib/repository";
import { profileBaseline, readProfileRevision } from "@/lib/research-profiles";
import type { ReviewDecision, ReviewDecisionInput, ReviewReport } from "@/lib/review-model";
import { writer, type getSession } from "@/lib/supabase";
import { citedSourceIds, type Project, type SavedSource } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type SaveResult = { status: "saved"; decision: ReviewDecision } | { status: "conflict" | "not-found" | "invalid" };
type ReviewEvidence = { normalized: ReturnType<typeof normalizeManuscript>; sources: SavedSource[]; checks: DoiCheck[] };

export async function buildReview(session: Session, project: Project, evidence?: ReviewEvidence) {
  const { document, recovered } = evidence?.normalized ?? normalizeManuscript(project.draft, project);
  const claimLimit = 100;
  const cited = citedSourceIds(document);
  const [profile, sources, checks, claims, results, history] = await Promise.all([
    readProfileRevision(session, project.id), evidence?.sources ?? listCitedSources(session, project.id, cited),
    evidence?.checks ?? readDoiChecks(session, project.id, cited),
    listClaimAssessments(session, project.id, { draftVersion: project.draft_version, limit: claimLimit + 1 }),
    reviewReportedResults(document, ids => readManuscriptRuns({ session, projectId: project.id }, ids)),
    earlierClaimChecks(session, project.id, project.draft_version, cited, claimLimit)
      .catch(() => ({ earlier: [], rechecks: [], limited: true })),
  ]);
  const canonical = profile ?? profileBaseline(project);
  const current = claims.slice(0, claimLimit);
  const pending = groupReassessments(await requiredReassessments(session, { ...project, draft: document }, current));
  const result = reviewManuscript(document, canonical.profile, project.mode, sources, checks, current,
    results.findings, { version: project.draft_version, ...history, pending });
  if (recovered) result.findings.unshift({ key: createHash("sha256").update("unsupported-manuscript-format-v1").digest("hex"),
    category: "structure", severity: "critical", title: "Manuscript formatting needs review",
    rationale: "The saved revision contains formatting that the checker can only inspect as recovered text.",
    fix: "Open the manuscript in Write and save a supported revision before completing the review." });
  return { ...result, limited: result.limited || results.limited || claims.length > claimLimit || history.limited || recovered,
    version: project.draft_version, profileVersion: canonical.version };
}

export async function readReviewReport(session: Session, project: Project, evidence?: ReviewEvidence): Promise<ReviewReport> {
  const report = await buildReview(session, project, evidence);
  const batches: string[][] = [];
  const keys = report.findings.map(({ key }) => key);
  for (let offset = 0; offset < keys.length; offset += 36) batches.push(keys.slice(offset, offset + 36));
  const decisions = await Promise.all(batches.map(async (batch) => {
    const { data, error } = await session.client.from("research_review_decisions").select("finding_key,state,note,version,updated_at")
      .eq("project_id", project.id).eq("owner_id", session.id).eq("draft_version", report.version).in("finding_key", batch);
    if (error) throw error;
    return data as ReviewDecision[];
  }));
  return { ...report, decisions: decisions.flat() };
}

export async function saveReviewDecision(session: Session, projectId: string, input: ReviewDecisionInput) {
  const { data, error } = await writer().rpc("save_research_review_decision", {
    p_owner_id: session.id, p_project_id: projectId, p_draft_version: input.draftVersion, p_finding_key: input.findingKey,
    p_version: input.version, p_state: input.state, p_note: input.note,
  });
  if (error) throw error;
  return data as SaveResult;
}
