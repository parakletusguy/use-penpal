import { NextResponse } from "next/server";
import { z } from "zod";
import { checkManuscriptAlignment, type AlignmentReport } from "@/lib/manuscript-alignment";
import { withPathwayOutline } from "@/lib/outline";
import { getProject } from "@/lib/repository";
import { profileBaseline, readProfileRevision } from "@/lib/research-profiles";
import { getSession } from "@/lib/supabase";
import { draftSchema, draftVersionSchema, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const draftVersion = z.string().regex(/^(0|[1-9]\d{0,9})$/).transform(Number).pipe(draftVersionSchema);

export async function GET(request: Request, { params }: Context) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return reply({ error: "Project not found." }, 404);
  const version = draftVersion.safeParse(new URL(request.url).searchParams.get("version"));
  if (!version.success) return reply({ error: "Choose a saved draft revision." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to check research alignment." }, 401);
    const project = await getProject(session, id);
    if (!project) return reply({ error: "Project not found." }, 404);
    if (project.draft_version !== version.data) return reply({ error: "A newer draft is saved. Reopen the draft to check the latest text." }, 409);
    const document = draftSchema.safeParse(project.draft);
    if (!document.success) return reply({ error: "The saved draft contains unsupported formatting. Open it in Write and save it before checking." }, 422);
    const profile = await readProfileRevision(session, id) ?? profileBaseline(project);
    const report: AlignmentReport = {
      draftVersion: project.draft_version, profileVersion: profile.version, stage: profile.profile.dataStage,
      ...checkManuscriptAlignment(withPathwayOutline(document.data, project.pathway, project.mode), profile.profile, project.mode),
    };
    return reply(report);
  } catch {
    return reply({ error: "The alignment check could not be completed. Try again." }, 503);
  }
}
