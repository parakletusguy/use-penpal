import { NextResponse } from "next/server";
import { z } from "zod";
import { applyImportInput } from "@/lib/manuscript-import";
import { applyManuscriptImport, downloadManuscript, readManuscriptImport, refreshWordImport } from "@/lib/manuscript-imports";
import { getProject, ownsProject } from "@/lib/repository";
import { readRevision } from "@/lib/revisions";
import { getSession } from "@/lib/supabase";
import { editableDraft, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string; importId: string }> };
export const maxDuration = 30;
const importCommand = z.union([
  z.strictObject({ action: z.literal("refresh-word") }),
  applyImportInput.extend({ extractionId: z.string().regex(/^[0-9a-f]{64}$/).optional() }),
]);
const headers = { "Cache-Control": "private, no-store" };
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers });
const missing = () => reply({ error: "Imported file not found." }, 404);

export async function GET(request: Request, { params }: Context) {
  const { id, importId } = await params;
  if (![id, importId].every((value) => projectIdSchema.safeParse(value).success)) return missing();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to open this file." }, 401);
    if (!await ownsProject(session, id)) return missing();
    if (new URL(request.url).searchParams.get("download") === "1") {
      const file = await downloadManuscript(session, id, importId);
      if (!file) return missing();
      const filename = encodeURIComponent(file.fileName).replace(/['()*]/g,
        (character) => "%" + character.charCodeAt(0).toString(16));
      return new Response(file.bytes, { headers: {
        ...headers, "Content-Type": "application/octet-stream", "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "attachment; filename*=UTF-8''" + filename,
      } });
    }
    const manuscript = await readManuscriptImport(session, id, importId);
    return manuscript ? reply({ manuscript }) : missing();
  } catch {
    return reply({ error: "This file could not be opened." }, 503);
  }
}

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the mapping as JSON." }, 415);
  }
  const { id, importId } = await params;
  if (![id, importId].every((value) => projectIdSchema.safeParse(value).success)) return missing();
  const raw = await request.text();
  if (raw.length > 16_000) return reply({ error: "The mapping is too large." }, 413);
  let payload: unknown;
  try { payload = JSON.parse(raw); }
  catch { return reply({ error: "The mapping could not be read." }, 400); }
  const input = importCommand.safeParse(payload);
  if (!input.success) return reply({ error: "Review the target for each extracted section." }, 400);
  const command = input.data;
  try {
    const session = await getSession();
    if (!session) return reply({ error: "action" in command ? "Sign in again to read the original." : "Sign in again to add these sections." }, 401);
    const [project, manuscript] = await Promise.all([
      getProject(session, id), readManuscriptImport(session, id, importId),
    ]);
    if (!project || !manuscript) return missing();
    if (manuscript.purpose === "ethics-support") return reply({ error: "Attach this file in the Methods workspace." }, 422);
    if (manuscript.purpose !== "manuscript") return reply({ error: "Cite this guide in the research profile." }, 422);
    const source = "action" in command || command.extractionId
      ? await refreshWordImport(session, project.id, manuscript, request.signal)
      : { manuscript, extractionId: undefined };
    if (!source) return missing();
    if ("error" in source) return reply({ error: source.error }, source.status);
    if ("action" in command) return reply(source);
    if (command.extractionId !== source.extractionId) {
      return reply({ error: "The Word preview has changed. Read the original again and review the mapping." }, 409);
    }
    if (!source.manuscript.sections.length) return reply({ error: "This file has no extracted text to map." }, 422);
    const saved = await applyManuscriptImport(session, project, source.manuscript, command);
    if (saved.status === "conflict") return reply({ error: "A newer draft revision exists. Reopen the draft and review the mapping again." }, 409);
    if (saved.status === "not-found") return missing();
    if (saved.status === "incompatible-draft") {
      return reply({ error: "This version of PenPal cannot add sections to that draft. Download a project copy in Data and privacy." }, 422);
    }
    if (saved.status !== "saved") return reply({ error: "Choose valid chapters and keep the combined draft within its size limit." }, 422);
    const revision = await readRevision(session, project, saved.version, { expandOutline: false });
    const document = revision && editableDraft(revision.document, project.pathway, project.mode);
    const newer = project.draft_version > saved.version ? { currentVersion: project.draft_version } : {};
    return document ? reply({ revision: { ...revision, document, ...newer } })
      : reply({ error: "The imported revision could not be opened. Retry the import." }, 503);
  } catch {
    return reply({ error: "action" in command ? "The Word preview could not be prepared. Try again."
      : "The selected sections could not be added. Try again." }, 503);
  }
}
