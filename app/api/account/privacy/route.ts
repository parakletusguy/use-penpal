import { after } from "next/server";
import { z } from "zod";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { readDeletionReceipts } from "@/lib/privacy-requests";
import { getSession, writer } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

const privacyAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("delete-project"), projectId: projectIdSchema, operationId: projectIdSchema,
    confirmation: z.literal("DELETE") }).strict(),
  z.object({ action: z.literal("retry-deletion"), requestId: projectIdSchema }).strict(),
  z.object({ action: z.literal("feedback"), operationId: projectIdSchema, message: z.string().trim().min(1).max(2000) }).strict(),
]);
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => Response.json(body, { status, headers });
const signedOut = () => reply({ error: "Sign in again to manage your data." }, 401);
export const maxDuration = 60;

export async function GET() {
  try {
    const session = await getSession();
    if (!session) return signedOut();
    return reply({ receipts: await readDeletionReceipts(session) });
  } catch {
    return reply({ error: "Deletion status is temporarily unavailable." }, 503);
  }
}

async function processDeletion(ownerId: string, requestId: string) {
  const { data, error } = await writer().rpc("process_research_project_deletion", {
    p_owner_id: ownerId, p_request_id: requestId,
  });
  if (error) throw error;
  return data as "completed" | "failed" | "not-found";
}

export async function POST(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "Use PenPal settings for this action." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the request as JSON." }, 415);
  }
  try {
    const session = await getSession();
    if (!session) return signedOut();
    const { data: { user }, error: authError } = await session.client.auth.getUser();
    if (authError || user?.id !== session.id) return signedOut();
    const bytes = await readBoundedUpload(request, 16_000);
    if (!bytes) return reply({ error: "The request exceeds the supported size." }, 413);
    let payload: unknown;
    try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return reply({ error: "The request could not be read." }, 400); }
    const input = privacyAction.safeParse(payload);
    if (!input.success) return reply({ error: "Check the requested action and try again." }, 400);
    const action = input.data;
    if (action.action === "feedback") {
      const { error } = await writer().from("research_feedback").upsert({
        owner_id: session.id, id: action.operationId, message: action.message,
      }, { onConflict: "owner_id,id", ignoreDuplicates: true });
      if (error) throw error;
      return reply({ status: "received" }, 201);
    }
    if (action.action === "retry-deletion") {
      const status = await processDeletion(session.id, action.requestId);
      if (status === "not-found") return reply({ error: "Deletion request not found." }, 404);
      if (status === "failed") return reply({ error: "Deletion is temporarily unavailable. Your request is saved." }, 503);
      return reply({ status });
    }
    const { data: requestId, error } = await writer().rpc("request_research_project_deletion", {
      p_owner_id: session.id, p_project_id: action.projectId, p_operation_id: action.operationId,
    });
    if (error) throw error;
    if (typeof requestId !== "string") return reply({ error: "Project not found." }, 404);
    const ownerId = session.id;
    after(async () => {
      try { await processDeletion(ownerId, requestId); }
      catch { console.error("Project deletion processing interrupted", { requestId }); }
    });
    return reply({ status: "requested", requestId }, 202);
  } catch {
    return reply({ error: "The request could not be completed. Try again." }, 503);
  }
}
