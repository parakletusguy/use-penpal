import { NextResponse } from "next/server";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { discoveryRetryAfter, reserveDiscoveryAttempt } from "@/lib/discovery-search";
import { journalSearchInput, journalTerms, savedManuscriptAbstract } from "@/lib/journal-match";
import { discoverJournals } from "@/lib/journal-providers";
import { withPathwayOutline } from "@/lib/outline";
import { getProject } from "@/lib/repository";
import { readProfileRevision } from "@/lib/research-profiles";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200, headers?: Record<string, string>) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store", ...headers },
});
const notFound = () => reply({ error: "Project not found." }, 404);

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "Open journal matching from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the match criteria as JSON." }, 415);
  }
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return notFound();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in to find journals for this saved manuscript." }, 401);
    const project = await getProject(session, id);
    if (!project) return notFound();
    const bytes = await readBoundedUpload(request, 4000);
    if (!bytes) return reply({ error: "The search criteria are too long." }, 413);
    let payload: unknown;
    try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return reply({ error: "The search criteria could not be read." }, 400); }
    const input = journalSearchInput.safeParse(payload);
    if (!input.success || !journalTerms(input.data.keywords).length) return reply({ error: "Enter at least one specific topic keyword." }, 400);
    if (project.draft_version !== input.data.version) return reply({ error: "The manuscript was saved again. Refresh to search using the current revision." }, 409);
    const profile = await readProfileRevision(session, id);
    if (!await reserveDiscoveryAttempt(session.id)) return reply({ error: "Your daily discovery limit has been reached. It resets at midnight UTC." },
      429, { "Retry-After": String(discoveryRetryAfter()) });
    const draft = withPathwayOutline(project.draft, project.pathway, project.mode);
    const report = await discoverJournals(input.data, { title: project.title, topic: profile?.profile.topic ?? "", abstract: savedManuscriptAbstract(draft) }, {
      signal: request.signal, openAlexKey: process.env.OPENALEX_API_KEY, crossrefMailto: process.env.CROSSREF_MAILTO,
    });
    if (Object.values(report.coverage).every((value) => value === "unavailable")) {
      return reply({ error: "Journal directories could not respond. Try again with the same criteria." }, 503);
    }
    return reply(report);
  } catch { return reply({ error: "The journal search could not be completed. Try again." }, 503); }
}
