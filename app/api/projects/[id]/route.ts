import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getProject, ownsProject, saveDoiSource, saveManualSource, saveSource } from "@/lib/repository";
import { commitRevision } from "@/lib/revisions";
import { dailyLimitMessage, discoveryRetryAfter, executeDiscoverySearch,
  logDiscoveryQuota, reserveDiscoveryAttempt } from "@/lib/discovery-search";
import { normalizeDoi } from "@/lib/providers";
import { getSession } from "@/lib/supabase";
import { doiSourceInput, draftInput, editableDraft, manualSourceInput, projectIdSchema, searchInput, sourceInput } from "@/lib/workflow";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
type Operation = "literature" | "draft";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const differentSavedDoi = () => fail("An existing source has a different DOI for this record. Review it in Saved sources.", 409);
function limitReached(traceId: string) {
  logDiscoveryQuota({ traceId, attempt: 1 });
  return NextResponse.json({ error: dailyLimitMessage, code: "discovery_quota_exhausted", retryable: false, traceId },
    { status: 429, headers: { "Retry-After": String(discoveryRetryAfter()) } });
}

async function handle(request: Request, context: Context, operation: Operation) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return fail("This request must come from PenPal.", 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return fail("Send this request as JSON.", 415);
  }
  const { id } = await context.params;
  if (!projectIdSchema.safeParse(id).success) return fail("Project not found.", 404);

  try {
    const session = await getSession();
    if (!session) return fail("Sign in again to continue.", 401);
    let currentVersion: number | undefined;
    if (operation === "draft") {
      const project = await getProject(session, id);
      if (!project) return fail("Project not found.", 404);
      currentVersion = project.draft_version;
      if (!editableDraft(project.draft, project.pathway, project.mode)) {
        return fail("This version of PenPal cannot edit the saved manuscript. Download a project copy in Data and privacy.", 422);
      }
    } else if (!await ownsProject(session, id)) return fail("Project not found.", 404);

    const raw = await request.text();
    if (raw.length > 200_000) return fail("This draft exceeds the supported size.", 413);
    let input: unknown;
    try { input = JSON.parse(raw); }
    catch { return fail("The request could not be read.", 400); }

    if (operation === "draft") {
      const draft = draftInput.safeParse(input);
      if (!draft.success) return fail("Use supported formatting and citations from this project.", 400);
      const saved = await commitRevision(session, id, draft.data);
      if (saved.status === "saved") {
        // A retry can return the original receipt after another tab has saved again.
        const newer = currentVersion !== undefined && currentVersion > saved.version;
        return NextResponse.json({ version: saved.version, ...(newer ? { currentVersion } : {}) },
          { headers: { "Cache-Control": "private, no-store" } });
      }
      if (saved.status === "invalid-source") return fail("One or more citations require a verified or user-supplied source from this project.", 422);
      if (saved.status === "conflict") return fail("Another tab saved a newer revision. Your local edits are still available.", 409);
      if (saved.status === "not-found") return fail("Project not found.", 404);
      return fail("This save request could not be used.", 400);
    }

    const search = searchInput.safeParse(input);
    if (search.success) {
      const traceId = randomUUID();
      const trace = { traceId, attempt: 1 };
      const reserved = await reserveDiscoveryAttempt(session.id);
      if (request.signal.aborted) return new Response(null, { status: 499 });
      if (!reserved) return limitReached(traceId);
      const result = await executeDiscoverySearch(search.data, trace, request.signal);
      if (request.signal.aborted) return new Response(null, { status: 499 });
      if (result.results) return NextResponse.json(result);
      return NextResponse.json({
        error: "We couldn’t get results from the selected providers. Your search terms are still here.",
        code: "discovery_provider_unavailable",
        coverage: result.coverage,
        retryable: true,
        traceId,
      }, { status: 503 });
    }

    const doiRequest = doiSourceInput.safeParse(input);
    if (doiRequest.success) {
      const doi = normalizeDoi(doiRequest.data.doi);
      if (!doi) return fail("Enter a DOI such as 10.1596/978-1-4648-1897-4 or a doi.org link.", 400);
      try {
        const source = await saveDoiSource(session, id, doi, request.signal, doiRequest.data.keepSeparateFrom);
        if (source === "quota") return limitReached(randomUUID());
        if (source === "conflict") return differentSavedDoi();
        if (!source) return fail("Neither provider found this DOI. Check the identifier and try again.", 404);
        return NextResponse.json(source);
      } catch {
        if (request.signal.aborted) return new Response(null, { status: 499 });
        return fail("PenPal couldn’t finish checking this DOI. Try again.", 503);
      }
    }

    if (input && typeof input === "object" && "action" in input && input.action === "save-manual") {
      const manual = manualSourceInput.safeParse(input);
      if (!manual.success) {
        return fail(manual.error.issues.some((issue) => issue.path[0] === "url")
          ? "Enter a complete HTTP or HTTPS link without credentials."
          : "Review the title, authors, publication year and source details.", 400);
      }
      const source = await saveManualSource(session, id, manual.data);
      return source ? NextResponse.json(source) : fail("Could not save this source. Try again.", 503);
    }

    const source = sourceInput.safeParse(input);
    if (!source.success) return fail("Enter a search of 2–220 characters or select a source.", 400);
    const saved = await saveSource(session, id, source.data.workId, request.signal, source.data.keepSeparateFrom);
    if (saved === "conflict") return differentSavedDoi();
    return saved ? NextResponse.json(saved) : fail("This source is no longer available.", 404);
  } catch {
    return fail(operation === "draft" ? "We couldn’t save your draft. Your changes are still here."
      : "We couldn’t complete that action. Please try again.", 503);
  }
}

export const POST = (request: Request, context: Context) => handle(request, context, "literature");
export const PATCH = (request: Request, context: Context) => handle(request, context, "draft");
