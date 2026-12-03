import { NextResponse } from "next/server";
import { findEvidence } from "@/lib/evidence";
import { readMatrix, saveMatrixField } from "@/lib/matrix";
import { matrixRequest } from "@/lib/matrix-fields";
import { ownsProject } from "@/lib/repository";
import { ownsSource } from "@/lib/source-texts";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

async function handle(request: Request, context: Context) {
  if (request.method === "POST" && request.headers.get("sec-fetch-site") === "cross-site") {
    return fail("This request must come from PenPal.", 403);
  }
  const { id } = await context.params;
  if (!projectIdSchema.safeParse(id).success) return fail("Project not found.", 404);
  try {
    const session = await getSession();
    if (!session) return fail("Sign in again to continue.", 401);
    if (!await ownsProject(session, id)) return fail("Project not found.", 404);
    if (request.method === "GET") return NextResponse.json({ fields: await readMatrix(session, id) }, { headers });
    if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      return fail("Send this request as JSON.", 415);
    }
    const raw = await request.text();
    if (raw.length > 9000) return fail("Enter up to 1,200 characters for each study detail.", 413);
    let input: unknown;
    try { input = JSON.parse(raw); } catch { input = null; }
    const result = matrixRequest.safeParse(input);
    if (!result.success) return fail("Check the field, status and text before continuing.", 400);
    const action = result.data;
    if (!await ownsSource(session, id, action.sourceId)) return fail("Source not found.", 404);
    if (action.action === "find-passage") {
      return NextResponse.json({ passages: await findEvidence(session, id, action.query, action.sourceId) }, { headers });
    }
    const field = await saveMatrixField(session, id, action);
    if (field === "changed") return fail("This field changed in another tab. Load the saved version before trying again.", 409);
    if (field === "invalid-evidence") return fail("The selected passage is no longer available for this source.", 422);
    return NextResponse.json({ field }, { headers });
  } catch {
    return fail("We couldn’t complete the matrix request. Try again.", 503);
  }
}

export const GET = handle;
export const POST = handle;
