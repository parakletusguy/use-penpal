import "server-only";
import { outlineOf, withPathwayOutline } from "@/lib/outline";
import { profileWithCitedRules, startingProfile, type ProfileRevision, type ProfileRevisionSummary, type ProfileReview,
  type ResearchProfile, type ReviewArea } from "@/lib/research-profile";
import { writer, type getSession } from "@/lib/supabase";
import type { Project } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type SaveResult = { status: "saved"; version: number } | {
  status: "not-found" | "conflict" | "invalid" | "invalid-guide" | "invalid-chapter";
};
const profileColumns = "version,changed_fields,created_at,profile";
const profileHistoryColumns = "version,changed_fields,created_at";
const reviewColumns = "area,changed_version,changed_fields,reviewed_version,reviewed_at";
const pageSize = 20;

export function profileBaseline(project: Project): ProfileRevision {
  return { version: 0, profile: startingProfile(project.title), changed_fields: [], created_at: project.updated_at };
}

export async function readProfileRevision(session: Session, projectId: string, version?: number) {
  const query = session.client.from("research_profile_revisions").select(profileColumns)
    .eq("project_id", projectId).eq("owner_id", session.id);
  const { data, error } = await (version === undefined
    ? query.order("version", { ascending: false }).limit(1) : query.eq("version", version)).maybeSingle();
  if (error) throw error;
  return data as ProfileRevision | null;
}

export async function listProfileRevisions(session: Session, projectId: string, before?: number) {
  const query = session.client.from("research_profile_revisions").select(profileHistoryColumns)
    .eq("project_id", projectId).eq("owner_id", session.id).order("version", { ascending: false }).limit(pageSize + 1);
  const { data, error } = await (before === undefined ? query : query.lt("version", before));
  if (error) throw error;
  const revisions = data as ProfileRevisionSummary[];
  return { revisions: revisions.slice(0, pageSize), next: revisions.length > pageSize ? revisions[pageSize - 1].version : null };
}

export async function readProfileReviews(session: Session, projectId: string) {
  const { data, error } = await session.client.from("research_profile_reviews").select(reviewColumns)
    .eq("project_id", projectId).eq("owner_id", session.id);
  if (error) throw error;
  return data as ProfileReview[];
}

export async function saveResearchProfile(session: Session, project: Project,
  input: { profile: ResearchProfile; version: number; operationId: string }) {
  const previous = await readProfileRevision(session, project.id, input.version);
  if (input.profile.citedRules?.length) {
    const outline = outlineOf(withPathwayOutline(project.draft, project.pathway, project.mode));
    const retained = new Map(previous?.profile.citedRules?.map(({ id, chapterId }) => [id, chapterId]));
    if (input.profile.citedRules.some(({ id, chapterId }) => chapterId && retained.get(id) !== chapterId
      && !outline.some((section) => section.id === chapterId))) return { status: "invalid-chapter" } as const;
  }
  const { data, error } = await writer().rpc("commit_research_profile", {
    p_owner_id: session.id, p_project_id: project.id, p_version: input.version,
    p_operation_id: input.operationId, p_profile: profileWithCitedRules(input.profile, previous?.profile),
  });
  if (error?.code === "23503") return { status: "invalid-guide" } as const;
  if (error) throw error;
  return data as SaveResult;
}

export async function reviewProfileArea(session: Session, projectId: string, area: ReviewArea, version: number) {
  const { data, error } = await writer().from("research_profile_reviews")
    .update({ reviewed_version: version, reviewed_at: new Date().toISOString() })
    .eq("project_id", projectId).eq("owner_id", session.id).eq("area", area).eq("changed_version", version)
    .select(reviewColumns).maybeSingle();
  if (error) throw error;
  return data as ProfileReview | null;
}
