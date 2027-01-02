import { withEttaRequest } from "@/lib/etta-run";
import { NextResponse } from "next/server";
import { checkClaim, correctClaimReview, lookupClaim, readClaimPanel } from "@/lib/claim-assessments";
import { claimRequest } from "@/lib/claims";
import { findEvidence } from "@/lib/evidence";
import { getProject, getSavedSource, ownsProject } from "@/lib/repository";
import { ownsSource } from "@/lib/source-texts";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
export const maxDuration = 25;
const headers = { "Cache-Control": "private, no-store" };
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers });
const fail = (error: string, status: number) => json({ error }, status);

async function handle(request: Request, context: Context) {
  if (request.method === "POST" && request.headers.get("sec-fetch-site") === "cross-site") return fail("This request must come from PenPal.", 403);
  const { id } = await context.params;
  if (!projectIdSchema.safeParse(id).success) return fail("Project not found.", 404);
  try {
    const session = await getSession();
    if (!session) return fail("Sign in again to continue.", 401);
    if (!await ownsProject(session, id)) return fail("Project not found.", 404);
    if (request.method === "GET") {
      const source = new URL(request.url).searchParams.get("abstract");
      if (source === null) {
        const project = await getProject(session, id);
        if (!project) return fail("Project not found.", 404);
        return json(await readClaimPanel(session, project));
      }
      if (!projectIdSchema.safeParse(source).success) return fail("Source not found.", 404);
      const record = await getSavedSource(session, id, source);
      return record?.abstract?.trim() ? json({ abstract: record.abstract }) : fail("No saved abstract for this source.", 404);
    }
    if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") return fail("Send this request as JSON.", 415);
    const body = await request.text();
    if (body.length > 4000) return fail("The claim request is too long.", 413);
    let input: unknown;
    try { input = JSON.parse(body); } catch { input = null; }
    const parsed = claimRequest.safeParse(input);
    if (!parsed.success) return fail("Check the claim details and confirm the request.", 400);
    const action = parsed.data;
    if (action.action === "find-passage") {
      if (!await ownsSource(session, id, action.sourceId)) return fail("Source not found.", 404);
      return json({ passages: await findEvidence(session, id, action.query, action.sourceId) });
    }
    if (action.action === "lookup") {
      const assessment = await lookupClaim(session, id, action);
      if (assessment === "stale") return fail("The saved check belongs to a different selection.", 409);
      return json({ assessment });
    }
    const result = action.action === "assess" ? await checkClaim(session, id, action, request.signal) : await correctClaimReview(session, id, action);
    if (result === "missing") return fail("The source or claim check could not be found.", 404);
    if (result === "stale") return fail("A saved version changed. Save any edits, refresh the project, then select the claim again.", 409);
    if (result === "invalid") return fail("Select claim text from a saved paragraph that cites this source.", 422);
    if (result === "invalid-evidence") return fail("Choose available text from the cited source.", 422);
    if (result === "limited") return fail("Etta has reached the current request limit. Try again later.", 429);
    if (result === "unavailable") return fail("Etta couldn’t assess this claim. The draft is still saved.", 503);
    return json({ assessment: result });
  } catch {
    return fail("We couldn’t complete the claim check. Try again.", 503);
  }
}

export const GET = handle;
export const POST = withEttaRequest(["claim-check"], handle);
