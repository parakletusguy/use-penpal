import { NextResponse } from "next/server";
import { outlineOf, withPathwayOutline } from "@/lib/outline";
import { projectNoteInput } from "@/lib/project-search";
import { saveProjectNote } from "@/lib/project-search-records";
import { getProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => reply({ error: "Project not found." }, 404);

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the note as JSON." }, 415);
  }
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to save this note." }, 401);
    const raw = await request.text();
    if (raw.length > 25_500) return reply({ error: "This note is too long." }, 413);
    let payload: unknown;
    try { payload = JSON.parse(raw); }
    catch { return reply({ error: "The note could not be read." }, 400); }
    const input = projectNoteInput.safeParse(payload);
    if (!input.success) return reply({ error: "Check the note title, text, and any links." }, 400);
    const project = await getProject(session, id);
    if (!project) return missing();
    const sectionId = input.data.section_id;
    if (sectionId && !outlineOf(withPathwayOutline(project.draft, project.pathway, project.mode)).some(({ id }) => id === sectionId)) {
      return reply({ error: "Choose a section in the current manuscript." }, 422);
    }
    const result = await saveProjectNote(session, id, input.data);
    if (result.status === "not-found") return missing();
    if (result.status === "conflict") return reply({ error: "This note changed in another tab. Reload to open the latest version." }, 409);
    if (result.status === "invalid-source") return reply({ error: "Choose a saved source from this project." }, 422);
    if (result.status !== "saved") return reply({ error: "This note could not be used." }, 400);
    return reply({ note: result.note }, input.data.version === null ? 201 : 200);
  } catch {
    return reply({ error: "The note could not be saved. Try again." }, 503);
  }
}
