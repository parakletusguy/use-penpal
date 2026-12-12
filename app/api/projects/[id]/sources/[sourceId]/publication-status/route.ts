import { NextResponse } from "next/server";
import { dailyLimitMessage, discoveryRetryAfter, reserveDiscoveryAttempt } from "@/lib/discovery-search";
import { fetchPublicationStatus } from "@/lib/providers";
import { getSavedSource, ownsProject, recordPublicationStatus } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string; sourceId: string }> };
export const maxDuration = 20;
const headers = { "Cache-Control": "private, no-store" };
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers });

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return json({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return json({ error: "Send this request as JSON." }, 415);
  }
  const { id, sourceId } = await params;
  if (!projectIdSchema.safeParse(id).success || !projectIdSchema.safeParse(sourceId).success) {
    return json({ error: "Saved source not found." }, 404);
  }
  try {
    const session = await getSession();
    if (!session) return json({ error: "Sign in again to check publication status." }, 401);
    const [project, source] = await Promise.all([ownsProject(session, id), getSavedSource(session, id, sourceId)]);
    if (!project || !source) return json({ error: "Saved source not found." }, 404);
    if (!source.doi && !source.workId) return json({ error: "This source has no DOI or OpenAlex record to check." }, 422);
    if (!await reserveDiscoveryAttempt(session.id)) {
      return NextResponse.json({ error: dailyLimitMessage }, {
        status: 429, headers: { ...headers, "Retry-After": String(discoveryRetryAfter()) },
      });
    }
    request.signal.throwIfAborted();
    const { status, incomplete } = await fetchPublicationStatus(source, request.signal);
    if (!status.crossref && !status.openAlex) return json({ error: "Publication status could not be checked. Try again later." }, 503);
    const current = await recordPublicationStatus(session, id, source, status);
    if (!current) return json({ error: "The saved source changed. Reopen it and try again." }, 409);
    return json({ status: current, incomplete });
  } catch {
    return json({ error: "Publication status could not be checked. Try again later." }, 503);
  }
}
