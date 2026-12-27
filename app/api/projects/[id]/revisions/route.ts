import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject } from "@/lib/repository";
import { commitRevision, listRevisions, readRevision } from "@/lib/revisions";
import { getSession } from "@/lib/supabase";
import { draftVersionSchema, editableDraft, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const invalidProject = () => reply({ error: "Project not found." }, 404);
const revisionParam = z.string().regex(/^(0|[1-9][0-9]{0,9})$/).transform(Number).pipe(draftVersionSchema);
const restoreInput = z.strictObject({ version: draftVersionSchema, restoreVersion: draftVersionSchema, operationId: z.uuid() });

export async function GET(request: Request, context: Context) {
  const { id } = await context.params;
  if (!projectIdSchema.safeParse(id).success) return invalidProject();
  const query = new URL(request.url).searchParams;
  const version = revisionParam.optional().safeParse(query.get("version") ?? undefined);
  const before = revisionParam.optional().safeParse(query.get("before") ?? undefined);
  if (!version.success || !before.success) return reply({ error: "Invalid revision number." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to open revision history." }, 401);
    const project = await getProject(session, id);
    if (!project) return invalidProject();
    if (version.data === undefined) return reply(await listRevisions(session, project, before.data));
    const revision = await readRevision(session, project, version.data, { expandOutline: false });
    if (!revision) return reply({ error: "Revision not found." }, 404);
    const document = editableDraft(revision.document, project.pathway, project.mode);
    if (!document) return reply({ error: "This revision cannot be compared here. Export it to review recoverable content or download a project copy in Data and privacy." }, 422);
    return reply({ revision: { ...revision, document } });
  } catch {
    return reply({ error: "Couldn’t load draft revisions. Try again." }, 503);
  }
}

export async function POST(request: Request, context: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send this request as JSON." }, 415);
  }
  const { id } = await context.params;
  if (!projectIdSchema.safeParse(id).success) return invalidProject();
  const raw = await request.text();
  if (raw.length > 1000) return reply({ error: "Invalid restore request." }, 413);
  let payload: unknown;
  try { payload = JSON.parse(raw); }
  catch { return reply({ error: "The restore request could not be read." }, 400); }
  const input = restoreInput.safeParse(payload);
  if (!input.success || input.data.restoreVersion >= input.data.version) return reply({ error: "Choose an earlier revision." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to restore a revision." }, 401);
    const project = await getProject(session, id);
    if (!project) return invalidProject();
    if (!editableDraft(project.draft, project.pathway, project.mode)) {
      return reply({ error: "This version of PenPal cannot edit the saved manuscript. Download a project copy in Data and privacy." }, 422);
    }
    const target = await readRevision(session, project, input.data.restoreVersion, { expandOutline: false });
    if (!target) return reply({ error: "Revision not found." }, 404);
    if (!editableDraft(target.document, project.pathway, project.mode)) {
      return reply({ error: "This version of PenPal cannot restore that revision. Download a project copy in Data and privacy." }, 422);
    }
    const saved = await commitRevision(session, id, input.data);
    if (saved.status === "not-found") return invalidProject();
    if (saved.status === "missing-revision") return reply({ error: "Revision not found." }, 404);
    if (saved.status === "conflict") return reply({ error: "A newer revision was saved. Reopen history to review it." }, 409);
    if (saved.status !== "saved") return reply({ error: "Couldn’t restore that revision." }, 400);
    const revision = await readRevision(session, project, saved.version, { expandOutline: false });
    const document = revision && editableDraft(revision.document, project.pathway, project.mode);
    const newer = project.draft_version > saved.version ? { currentVersion: project.draft_version } : {};
    return document ? reply({ revision: { ...revision, document, ...newer } })
      : reply({ error: "The restored revision could not be opened. Refresh history to check the saved draft." }, 503);
  } catch {
    return reply({ error: "Couldn’t restore that revision. Try again." }, 503);
  }
}
