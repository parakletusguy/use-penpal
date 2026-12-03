import { NextResponse } from "next/server";
import { findEvidence, searchEvidenceByMeaning } from "@/lib/evidence";
import { rankEvidence } from "@/lib/evidence-ranking";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { evidenceSearchInput, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
export const maxDuration = 25;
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
    let input: unknown;
    try { input = JSON.parse(raw); }
    catch { input = null; }
    const search = evidenceSearchInput.safeParse(input);
    if (!search.success) return fail("Enter 2–220 characters and check your search options.", 400);
    const { query, includeMeaning } = search.data;
    const [keyword, meaning] = await Promise.all([
      findEvidence(session, id, query),
      includeMeaning ? searchEvidenceByMeaning(session, id, query, request.signal) : null,
    ]);
    return NextResponse.json({ results: rankEvidence(keyword, meaning?.results ?? []),
      meaningCoverage: meaning?.coverage ?? "off" }, { headers });
  } catch {
    return fail("We couldn’t search the attached text. Try again.", 503);
  }
}
