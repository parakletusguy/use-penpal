import { NextResponse } from "next/server";
import { findEvidence } from "@/lib/evidence";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { evidenceQuery, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

export async function POST(request: Request, context: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return fail("This request must come from PenPal.", 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return fail("Send this request as JSON.", 415);
  }
  const { id } = await context.params;
  if (!projectIdSchema.safeParse(id).success) return fail("Project not found.", 404);
  try {
    const session = await getSession();
    if (!session) return fail("Sign in again to continue.", 401);
    if (!await ownsProject(session, id)) return fail("Project not found.", 404);
    const raw = await request.text();
    if (raw.length > 2000) return fail("Enter up to 220 characters.", 413);
    let input: { query?: unknown } | null;
    try { input = JSON.parse(raw); }
    catch { input = null; }
    const query = evidenceQuery.safeParse(input?.query);
    if (!query.success) return fail("Enter 2–220 characters to search.", 400);
    return NextResponse.json({ results: await findEvidence(session, id, query.data) }, { headers });
  } catch {
    return fail("We couldn’t search the attached text. Try again.", 503);
  }
}
