import { NextResponse } from "next/server";
import { searchProject } from "@/lib/project-search-records";
import { projectSearchInput } from "@/lib/project-search";
import { getProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => reply({ error: "Project not found." }, 404);

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the search as JSON." }, 415);
  }
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to search this project." }, 401);
    const raw = await request.text();
    if (raw.length > 1_500) return reply({ error: "This search is too long." }, 413);
    let payload: unknown;
    try { payload = JSON.parse(raw); }
    catch { return reply({ error: "The search could not be read." }, 400); }
    const input = projectSearchInput.safeParse(payload);
    if (!input.success) return reply({ error: "Enter 2–120 characters and choose where to search." }, 400);
    const project = await getProject(session, id);
    if (!project) return missing();
    return reply(await searchProject(session, project, input.data));
  } catch {
    return reply({ error: "This project could not be searched. Try again." }, 503);
  }
}
