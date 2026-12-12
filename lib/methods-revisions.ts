import "server-only";
import type { MethodsInput, MethodsRevision, MethodsWorkspace } from "@/lib/methods-plan";
import { profileBaseline, readProfileRevision } from "@/lib/research-profiles";
import { writer, type getSession } from "@/lib/supabase";
import type { Project } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type SaveResult = { status: "saved"; revision: MethodsRevision } | {
  status: "conflict" | "profile-conflict" | "invalid" | "not-found";
};
const columns = "version,profile_version,confirmed_at,created_at,plan";

export async function readMethodsWorkspace(session: Session, project: Project): Promise<MethodsWorkspace> {
  const [savedProfile, saved] = await Promise.all([
    readProfileRevision(session, project.id),
    session.client.from("research_methods_revisions").select(columns)
      .eq("owner_id", session.id).eq("project_id", project.id).order("version", { ascending: false }).limit(1).maybeSingle<MethodsRevision>(),
  ]);
  if (saved.error) throw saved.error;
  const currentProfile = savedProfile ?? profileBaseline(project);
  const { objectives, questions, hypotheses, variables } = currentProfile.profile;
  return { profile: { objectives, questions, hypotheses, variables }, profileVersion: currentProfile.version, revision: saved.data };
}

export async function readMethodsHistory(session: Session, projectId: string, version?: number) {
  const summary = "version,profile_version,confirmed_at,created_at";
  const query = session.client.from("research_methods_revisions")
    .select(version === undefined ? summary : columns).eq("owner_id", session.id).eq("project_id", projectId);
  const { data, error } = await (version === undefined
    ? query.order("version", { ascending: false }).limit(20) : query.eq("version", version));
  if (error) throw error;
  return data as unknown as MethodsRevision[];
}

export async function saveMethodsPlan(session: Session, projectId: string, input: MethodsInput) {
  const { data, error } = await writer().rpc("save_research_methods_plan", {
    p_owner_id: session.id, p_project_id: projectId, p_version: input.version, p_profile_version: input.profileVersion,
    p_operation_id: input.operationId, p_plan: input.plan, p_confirm: input.confirm,
  });
  if (error) throw error;
  return data as SaveResult;
}
