import { after } from "next/server";
import { z } from "zod";
import {
  accountDeletionEnabled, processAccountDeletion, readAccountDeletion,
  receiptDigest, recordAccountDeletion, requestedAccountDeletion,
} from "@/lib/account-deletion";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { codesUnavailable, emailCodeError, emailCodeLength } from "@/lib/email-code";
import { deletionReceiptPattern } from "@/lib/deletion-receipt";
import { getSession, isolatedAuthClient } from "@/lib/supabase";

const receipt = z.string().regex(deletionReceiptPattern);
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("send-code"), expectedOwnerId: z.uuid() }).strict(),
  z.object({ action: z.literal("confirm"), expectedOwnerId: z.uuid(), code: z.string(),
    confirmation: z.literal("DELETE"), receipt }).strict(),
  z.object({ action: z.literal("read"), receipt }).strict(),
  z.object({ action: z.literal("retry"), receipt }).strict(),
]);
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => Response.json(body, { status, headers });
export const maxDuration = 60;

function scheduleDeletion(hash: string) {
  after(async () => {
    try { await processAccountDeletion(hash); }
    catch { console.error("Account deletion processing interrupted."); }
  });
}

export async function POST(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "Open the request in PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the request as JSON." }, 415);
  }
  try {
    const bytes = await readBoundedUpload(request, 2000);
    if (!bytes) return reply({ error: "The request is too large." }, 413);
    let payload: unknown;
    try { payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return reply({ error: "The request could not be read." }, 400); }
    const parsed = input.safeParse(payload);
    if (!parsed.success) return reply({ error: "Check the verification code or receipt and try again." }, 400);
    const action = parsed.data;

    if (action.action === "read" || action.action === "retry") {
      const hash = receiptDigest(action.receipt);
      const status = await readAccountDeletion(hash);
      if (!status) return reply({ error: "Deletion receipt not found." }, 404);
      if (action.action === "retry" && (status.state === "interrupted" || status.state === "requested")) scheduleDeletion(hash);
      return reply({ receipt: status });
    }

    const codeLength = emailCodeLength(process.env.PENPAL_EMAIL_CODE_LENGTH);
    if (!codeLength) return reply({ error: codesUnavailable }, 503);
    if (action.action === "confirm" && emailCodeError(action.code, codeLength)) {
      return reply({ error: "Check the verification code or receipt and try again." }, 400);
    }
    if (!accountDeletionEnabled()) return reply({ error: "Account deletion is unavailable here." }, 503);
    const session = await getSession();
    if (!session?.email) return reply({ error: "Sign in again to request account deletion." }, 401);
    if (action.expectedOwnerId !== session.id) {
      return reply({ error: "The signed-in account changed. Reload Data and privacy before continuing." }, 409);
    }
    const auth = isolatedAuthClient().auth;
    if (action.action === "send-code") {
      const origin = process.env.APP_URL;
      const { error } = await auth.signInWithOtp({
        email: session.email,
        options: {
          shouldCreateUser: false,
          ...(origin && { emailRedirectTo: new URL("/auth/callback", origin).toString() }),
        },
      });
      if (error) return reply({ error: "The code could not be sent. Wait a moment and try again." }, 503);
      return reply({ status: "sent", codeLength });
    }

    const hash = receiptDigest(action.receipt);
    let ownership = await requestedAccountDeletion(session.id, hash);
    if (ownership === "none") {
      const { data, error } = await auth.verifyOtp({ email: session.email, token: action.code, type: "email" });
      if (error || data.user?.id !== session.id || !data.session) {
        return reply({ error: "The code could not be verified. Use the latest email or request a new code." }, 400);
      }
      ownership = await recordAccountDeletion(session.id, hash);
    }
    if (ownership === "another") {
      return reply({ error: "An account deletion request already exists. Open your original receipt link." }, 409);
    }
    scheduleDeletion(hash);
    try { await session.client.auth.signOut({ scope: "local" }); }
    catch { /* The accepted request remains in the queue. */ }
    return reply({ status: "requested" }, 202);
  } catch {
    return reply({ error: "Account deletion is temporarily unavailable. Try again." }, 503);
  }
}
