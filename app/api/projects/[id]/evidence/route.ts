import { withEttaRequest } from "@/lib/etta-run";
import { NextResponse } from "next/server";
import { findEvidence, searchEvidenceByMeaning } from "@/lib/evidence";
import { synthesiseEvidence } from "@/lib/evidence-synthesis";
import { rankEvidence } from "@/lib/evidence-ranking";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { synthesisInput } from "@/lib/synthesis";
import { evidenceSearchInput, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
export const maxDuration = 25;
const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

export const POST = withEttaRequest(["synthesis", "evidence-search"], handlePost);

async function handlePost(request: Request, context: Context) {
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
    if (raw.length > 5000) return fail("The evidence request is too long.", 413);
    let input: unknown;
    try { input = JSON.parse(raw); }
    catch { input = null; }
    if (input && typeof input === "object" && "action" in input) {
      const synthesis = synthesisInput.safeParse(input);
      if (!synthesis.success) return fail("Choose the passages and confirm the request to send them.", 400);
      const result = await synthesiseEvidence(session, id, synthesis.data.query, synthesis.data.passages, request.signal);
      if (result === "missing") return fail("One or more passages are unavailable. Run the evidence search again.", 422);
      if (result === "limited") return fail("Etta has reached the current request limit. You can still review the passages.", 429);
      if (result === "unavailable") return fail("Etta couldn’t group these passages. Your search results are still available.", 503);
      return NextResponse.json(result, { headers });
    }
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
