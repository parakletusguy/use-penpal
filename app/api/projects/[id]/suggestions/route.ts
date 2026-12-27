import { withEttaRequest } from "@/lib/etta-run";
import { NextResponse } from "next/server";
import { getProject, ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { decideWritingSuggestion, generateWritingSuggestion, listWritingSuggestions } from "@/lib/writing-review";
import { writingRequest } from "@/lib/writing-suggestions";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
export const maxDuration = 25;
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return reply({ error: "Project not found." }, 404);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to review writing suggestions." }, 401);
    if (!await ownsProject(session, id)) return reply({ error: "Project not found." }, 404);
    return reply({ suggestions: await listWritingSuggestions(session, id) });
  } catch {
    return reply({ error: "Writing suggestions could not be opened. Try again." }, 503);
  }
}

export const POST = withEttaRequest(["writing-suggestion"], handlePost);

async function handlePost(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the writing request as JSON." }, 415);
  }
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return reply({ error: "Project not found." }, 404);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to use Etta in this draft." }, 401);
    const body = await request.text();
    if (body.length > 8_000) return reply({ error: "The writing request is too long." }, 413);
    let payload: unknown;
    try { payload = JSON.parse(body); }
    catch { return reply({ error: "The writing request could not be read." }, 400); }
    const input = writingRequest.safeParse(payload);
    if (!input.success) return reply({ error: "Check the selected text and confirm your request." }, 400);
    const project = await getProject(session, id);
    if (!project) return reply({ error: "Project not found." }, 404);
    const result = input.data.action === "generate" || input.data.action === "preview"
      ? await generateWritingSuggestion(session, project, input.data, request.signal)
      : await decideWritingSuggestion(session, project, input.data);
    if (result === "not-found") return reply({ error: "Suggestion not found." }, 404);
    if (result === "incompatible-draft") {
      return reply({ error: "This version of PenPal cannot edit that manuscript. Download a project copy in Data and privacy." }, 422);
    }
    if (result === "conflict") return reply({ error: "The draft, research profile, or suggestion has changed. Reopen your draft before requesting another edit." }, 409);
    if (result === "contact") return reply({ error: "The selection or abstract appears to contain an email address. Remove it or choose a different passage or abstract." }, 422);
    if (result === "invalid-evidence") return reply({ error: "Choose a cited source with a saved abstract." }, 422);
    if (result === "invalid") return reply({ error: "Use a text selection in one paragraph and keep the replacement within the supported length." }, 422);
    if (result === "limited") return reply({ error: "Etta has reached the current request limit. Try again later." }, 429);
    if (result === "unavailable") return reply({ error: "Etta couldn’t complete this writing request. Try again." }, 503);
    if (result === "no-change") return reply({ suggestion: null });
    if (result === "rejected") return reply({ rejected: true });
    if ("disclosure" in result) return reply(result);
    return "proposal" in result ? reply({ suggestion: result }) : reply({ revision: result });
  } catch {
    return reply({ error: "This writing request could not be completed. Try again." }, 503);
  }
}
