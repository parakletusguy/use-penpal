import { NextResponse } from "next/server";
import { z } from "zod";
import { discoveryJobResponse, maxDiscoveryAttempts, updateDiscoveryJob } from "@/lib/discovery-jobs";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

export const maxDuration = 30;
type Context = { params: Promise<{ id: string; action: string }> };
const commandInput = z.object({ attempt: z.number().int().min(1).max(maxDiscoveryAttempts) });
const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

export async function POST(request: Request, context: Context) {
  const { id, action } = await context.params;
  if (action !== "cancel" && action !== "retry") return fail("Search action not found.", 404);
  if (request.headers.get("sec-fetch-site") === "cross-site") return fail("This request must come from PenPal.", 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return fail("Send this request as JSON.", 415);
  }
  try {
    const session = await getSession();
    if (!session) return fail("Sign in again to continue.", 401);
    if (!projectIdSchema.safeParse(id).success) return fail("Search not found.", 404);
    const input = commandInput.safeParse(await request.json().catch(() => null));
    if (!input.success) return fail("Provide the current search attempt.", 400);
    const job = await updateDiscoveryJob(session, id, action, input.data.attempt);
    if (!job) return fail("Search not found.", 404);
    return NextResponse.json({ job: discoveryJobResponse(job) }, { headers });
  } catch {
    return fail("We couldn’t update this search. Try again.", 503);
  }
}
