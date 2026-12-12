import { NextResponse } from "next/server";
import { z } from "zod";
import { createDiscoveryJob, discoveryJobResponse, getLatestDiscoveryJob } from "@/lib/discovery-jobs";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema, searchInput } from "@/lib/workflow";

export const maxDuration = 30;
type Context = { params: Promise<{ id: string }> };
const startInput = z.object({ id: z.uuid(), search: searchInput });
const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

export async function GET(_request: Request, context: Context) {
  const { id } = await context.params;
  try {
    const session = await getSession();
    if (!session) return fail("Sign in again to continue.", 401);
    if (!projectIdSchema.safeParse(id).success || !await ownsProject(session, id)) return fail("Project not found.", 404);
    const job = await getLatestDiscoveryJob(session, id);
    return NextResponse.json({ job: job ? discoveryJobResponse(job) : null }, { headers });
  } catch {
    return fail("We couldn’t load your latest search. Try again.", 503);
  }
}

export async function POST(request: Request, context: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return fail("This request must come from PenPal.", 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return fail("Send this request as JSON.", 415);
  }
  const { id } = await context.params;
  try {
    const session = await getSession();
    if (!session) return fail("Sign in again to continue.", 401);
    if (!projectIdSchema.safeParse(id).success || !await ownsProject(session, id)) return fail("Project not found.", 404);

    const input = startInput.safeParse(await request.json().catch(() => null));
    if (!input.success) return fail("Enter a search of 2–220 characters and valid filters.", 400);
    const job = await createDiscoveryJob(session, id, input.data.id, input.data.search);
    if (!job) return fail("Start a new search with a new request ID.", 409);
    const pending = job.status === "queued" || job.status === "running";
    return NextResponse.json({ job: discoveryJobResponse(job) }, { status: pending ? 202 : 200, headers });
  } catch {
    return fail("We couldn’t start this search. Try again.", 503);
  }
}
