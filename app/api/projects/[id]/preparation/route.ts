import { NextResponse } from "next/server";
import { z } from "zod";
import { formatCitations, type CitationOption } from "@/lib/citations";
import { collectPreparationContext } from "@/lib/manuscript-preparation";
import { withPathwayOutline } from "@/lib/outline";
import { getProject, listCitedSources } from "@/lib/repository";
import { profileBaseline, readProfileRevision } from "@/lib/research-profiles";
import { getSession } from "@/lib/supabase";
import { citedSourceIds, draftSchema, draftVersionSchema, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const versionParam = z.string().regex(/^(0|[1-9]\d{0,9})$/).transform(Number).pipe(draftVersionSchema);

export async function GET(request: Request, { params }: Context) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return reply({ error: "Project not found." }, 404);
  const version = versionParam.safeParse(new URL(request.url).searchParams.get("version"));
  if (!version.success) return reply({ error: "Choose a saved draft revision." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to prepare your manuscript." }, 401);
    const project = await getProject(session, id);
    if (!project) return reply({ error: "Project not found." }, 404);
    if (project.draft_version !== version.data) return reply({ error: "A newer draft is saved. Reopen the draft to use the latest text." }, 409);
    const parsed = draftSchema.safeParse(project.draft);
    if (!parsed.success) return reply({ error: "Open and save the draft in Write to use supported manuscript formatting." }, 422);

    const profile = await readProfileRevision(session, id) ?? profileBaseline(project);
    const citationOptions = new Map<string, CitationOption>();
    const document = withPathwayOutline(parsed.data, project.pathway, project.mode);
    if (profile.profile.dataStage === "collected" || profile.profile.dataStage === "analysed") {
      const sources = await listCitedSources(session, id, citedSourceIds(document));
      for (const source of sources) {
        const [citation] = formatCitations([source], project.citation_style);
        if (citation) citationOptions.set(citation.id, citation);
      }
    }
    return reply(collectPreparationContext(document, project.draft_version, profile, citationOptions));
  } catch {
    return reply({ error: "The preparation workspace could not be opened. Try again." }, 503);
  }
}
