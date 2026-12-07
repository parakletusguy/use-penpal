import { NextResponse } from "next/server";
import { readDoiChecks, refreshDoiChecks } from "@/lib/citation-links";
import { getProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
export const maxDuration = 20;
const headers = { "Cache-Control": "private, no-store" };
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers });

async function handle(request: Request, context: Context) {
  if (request.method === "POST" && request.headers.get("sec-fetch-site") === "cross-site") {
    return json({ error: "This request must come from PenPal." }, 403);
  }
  if (request.method === "POST" && request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return json({ error: "Send this request as JSON." }, 415);
  }
  const { id } = await context.params;
  if (!projectIdSchema.safeParse(id).success) return json({ error: "Project not found." }, 404);
  try {
    const session = await getSession();
    if (!session) return json({ error: "Sign in again to continue." }, 401);
    const project = await getProject(session, id);
    if (!project) return json({ error: "Project not found." }, 404);
    return request.method === "GET"
      ? json({ checks: await readDoiChecks(session, id) })
      : json(await refreshDoiChecks(session, id, project.draft, request.signal));
  } catch {
    return json({ error: "We couldn’t complete the DOI resolver check. Try again." }, 503);
  }
}

export const GET = handle;
export const POST = handle;
