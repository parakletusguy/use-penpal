import { NextResponse } from "next/server";
import { ownsProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { addSourceText, deleteSourceText, ownsSource, readSourceText, readSourceTexts } from "@/lib/source-texts";
import { uploadScanFailure, uploadScannerConfigured } from "@/lib/upload-scan";
import { projectIdSchema, sourceTextFileByteLimit, sourceTextInput, sourceTextLimit } from "@/lib/workflow";

type Context = { params: Promise<{ id: string; sourceId: string }> };
const headers = { "Cache-Control": "private, no-store" };
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers });
const fail = (error: string, status: number) => json({ error }, status);
const byteLimit = 6 * sourceTextLimit + 24_000;

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let read = 0;
  let body = "";
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      read += chunk.value.byteLength;
      if (read > byteLimit) {
        await reader.cancel();
        return undefined;
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

async function handle(request: Request, context: Context) {
  if (request.method !== "GET" && request.headers.get("sec-fetch-site") === "cross-site") {
    return fail("This request must come from PenPal.", 403);
  }
  const { id, sourceId } = await context.params;
  if (!projectIdSchema.safeParse(id).success || !projectIdSchema.safeParse(sourceId).success) {
    return fail("Source not found.", 404);
  }
  try {
    const session = await getSession();
    if (!session) return fail("Sign in again to continue.", 401);
    const [project, source] = await Promise.all([ownsProject(session, id), ownsSource(session, id, sourceId)]);
    if (!project || !source) return fail("Source not found.", 404);

    const textId = new URL(request.url).searchParams.get("text");
    if (textId !== null && !projectIdSchema.safeParse(textId).success) return fail("Source text not found.", 404);
    if (request.method === "GET") {
      if (!textId) return json({ texts: await readSourceTexts(session, id, sourceId), uploadsConfigured: uploadScannerConfigured() });
      const entry = await readSourceText(session, id, sourceId, textId);
      return entry ? json({ entry }) : fail("Source text not found.", 404);
    }
    if (request.method === "DELETE") {
      if (!textId) return fail("Source text not found.", 404);
      await deleteSourceText(session, id, sourceId, textId);
      return json({ removed: true });
    }
    if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
      return fail("Send this request as JSON.", 415);
    }
    const body = await readBody(request);
    if (body === undefined) return fail("This text is too long. Attach a smaller excerpt.", 413);
    const input = sourceTextInput.safeParse(body);
    if (!input.success) return fail(input.error.issues[0]?.message ?? "Check the text and its source details.", 400);
    request.signal.throwIfAborted();
    if (input.data.origin.kind === "text-file") {
      // The schema normalises whitespace for passage indexing. Scan the original UTF-8 bytes first.
      const original = Buffer.from((body as { body: string }).body, "utf8");
      if (original.length > sourceTextFileByteLimit) return fail("Choose a smaller .txt file.", 413);
      const failure = await uploadScanFailure(original, request.signal);
      if (failure) return fail(failure.error, failure.status);
      request.signal.throwIfAborted();
    }
    const entry = await addSourceText(session, id, sourceId, input.data);
    return entry ? json({ entry }, 201) : fail("This save request already exists with different details.", 409);
  } catch {
    return fail("We couldn’t complete that source text request. Try again.", 503);
  }
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
