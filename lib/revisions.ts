import "server-only";
import { randomUUID } from "node:crypto";
import { withPathwayOutline } from "@/lib/outline";
import type { DraftRevision, RevisionSummary } from "@/lib/revision-model";
import { writer, type getSession } from "@/lib/supabase";
import type { CitationStyle, Draft, Project } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type SaveInput = { version: number; document: Draft; citationStyle?: CitationStyle; origin?: "manual" | "autosave"; operationId?: string };
type RestoreInput = { version: number; restoreVersion: number; operationId: string };
export type CommitResult =
  | { status: "saved"; version: number }
  | { status: "conflict" | "invalid-source" | "not-found" | "missing-revision" | "invalid" };

const summaries = "version,citation_style,origin,restored_from,created_at,research_manuscript_import_applications(import_id),research_writing_suggestions(id,proposal,applied_text)";
const pageSize = 25;
type SuggestionLink = { id: string; proposal: string; applied_text: string };
type RevisionLinks = {
  research_manuscript_import_applications?: { import_id: string } | { import_id: string }[] | null;
  research_writing_suggestions?: SuggestionLink | SuggestionLink[] | null;
};

function includeLinks<T extends RevisionSummary>(row: T & RevisionLinks) {
  const { research_manuscript_import_applications: imports, research_writing_suggestions: suggestions, ...revision } = row;
  const application = Array.isArray(imports) ? imports[0] : imports;
  const suggestion = Array.isArray(suggestions) ? suggestions[0] : suggestions;
  return { ...revision, import_id: application?.import_id,
    suggestion: suggestion ? { id: suggestion.id, edited: suggestion.proposal !== suggestion.applied_text } : undefined };
}

function baseline(project: Project): RevisionSummary {
  return { version: project.draft_version, citation_style: project.citation_style,
    origin: "initial", restored_from: null, created_at: project.updated_at };
}

export async function listRevisions(session: Session, project: Project, before?: number) {
  const query = session.client.from("research_project_revisions").select(summaries)
    .eq("project_id", project.id).eq("owner_id", session.id).order("version", { ascending: false }).limit(pageSize + 1);
  const { data, error } = await (before === undefined ? query : query.lt("version", before));
  if (error) throw error;
  const revisions = (data as unknown as (RevisionSummary & RevisionLinks)[]).map(includeLinks);
  if (before === undefined && !revisions.length) {
    return { revisions: [baseline(project)], next: null };
  }
  return { revisions: revisions.slice(0, pageSize), next: revisions.length > pageSize ? revisions[pageSize - 1].version : null };
}

export async function readRevision(session: Session, project: Project, version: number, { expandOutline = true } = {}) {
  const { data, error } = await session.client.from("research_project_revisions").select(summaries + ",document")
    .eq("project_id", project.id).eq("owner_id", session.id).eq("version", version).maybeSingle();
  if (error) throw error;
  const row = data as unknown as (DraftRevision & RevisionLinks) | null;
  const revision = row ? includeLinks(row) : version === project.draft_version ? { ...baseline(project), document: project.draft } : null;
  return revision && expandOutline ? { ...revision, document: withPathwayOutline(revision.document, project.pathway, project.mode) } : revision;
}

export async function commitRevision(session: Session, projectId: string, input: SaveInput | RestoreInput) {
  const restore = "restoreVersion" in input;
  const { data, error } = await writer().rpc("commit_research_project_revision", {
    p_owner_id: session.id, p_project_id: projectId, p_version: input.version,
    p_operation_id: input.operationId ?? randomUUID(), p_origin: restore ? "restored" : input.origin ?? "manual",
    p_document: restore ? null : input.document, p_citation_style: restore ? null : input.citationStyle ?? null,
    p_restore_version: restore ? input.restoreVersion : null,
  });
  if (error) throw error;
  return data as CommitResult;
}
