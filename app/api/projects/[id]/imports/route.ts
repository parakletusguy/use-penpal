import { NextResponse } from "next/server";
import { matchesManuscriptFormat } from "@/lib/manuscript-extraction";
import { guidePurposes, manuscriptMaxBytes, type FilePurpose } from "@/lib/manuscript-import";
import { listManuscriptImports, manuscriptFileName, storeManuscriptImport } from "@/lib/manuscript-imports";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
export const runtime = "nodejs";
export const maxDuration = 30;
const headers = { "Cache-Control": "private, no-store" };
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers });
const notFound = () => reply({ error: "Project not found." }, 404);

export async function GET(request: Request, { params }: Context) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return notFound();
  const query = new URL(request.url).searchParams;
  const rawOffset = query.get("offset") ?? "0";
  const kind = query.get("kind") ?? "manuscript";
  if (kind !== "guidance" && kind !== "manuscript") return reply({ error: "Unknown archive category." }, 400);
  if (!/^\d{1,6}$/.test(rawOffset)) return reply({ error: "Invalid archive page." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to view imported files." }, 401);
    if (!await ownsProject(session, id)) return notFound();
    return reply(await listManuscriptImports(session, id, Number(rawOffset), kind));
  } catch {
    return reply({ error: "The file archive could not be loaded." }, 503);
  }
}

async function readUpload(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > manuscriptMaxBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return notFound();
  const file = manuscriptFileName(request.headers.get("x-penpal-file-name"));
  const rawPurpose = request.headers.get("x-penpal-file-purpose") ?? "manuscript";
  const purpose: FilePurpose | undefined = rawPurpose === "manuscript"
    ? rawPurpose : guidePurposes.find((value) => value === rawPurpose);
  if (!purpose) return reply({ error: "Choose the type of file you’re uploading." }, 400);
  if (!file || request.headers.get("content-type") !== "application/octet-stream") {
    return reply({ error: "Choose a DOCX, PDF, or UTF-8 TXT file with a name up to 180 characters." }, 415);
  }
  const tooLarge = () => reply({ error: "Choose a file up to 3 MB." }, 413);
  if (Number(request.headers.get("content-length")) > manuscriptMaxBytes) return tooLarge();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to upload a file." }, 401);
    if (!await ownsProject(session, id)) return notFound();
    const bytes = await readUpload(request);
    if (!bytes) return tooLarge();
    if (!bytes.length || !matchesManuscriptFormat(bytes, file.format)) {
      return reply({ error: "The file is empty or its contents don’t match the selected format." }, 415);
    }
    const manuscript = await storeManuscriptImport(session, id, file, bytes, purpose);
    return manuscript ? reply({ manuscript }, 201) : reply({ error: "The import could not be saved. Retry the upload." }, 503);
  } catch {
    return reply({ error: "The import could not be saved. Retry the upload." }, 503);
  }
}
