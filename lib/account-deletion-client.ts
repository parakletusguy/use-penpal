import { z } from "zod";
import { codesUnavailable, emailCodeError, type EmailCodeLength } from "./email-code.ts";
import { deletionReceiptPattern, type AccountDeletionReceipt } from "./deletion-receipt.ts";

const endpoint = "/api/account/deletion";
const accountChanged = "The signed-in account changed. Reload Data and privacy before continuing.";
const existingRequest = "An account deletion request already exists. Open your original receipt link.";
const owner = z.uuid();
const token = z.string().regex(deletionReceiptPattern);
const confirmation = z.strictObject({
  expectedOwnerId: owner, code: z.string(), confirmation: z.literal("DELETE"), receipt: token,
});
const sent = z.strictObject({ status: z.literal("sent"), codeLength: z.union([z.literal(6), z.literal(8)]) });
const requested = z.strictObject({ status: z.literal("requested") });
const timestamp = z.iso.datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const receiptResponse = z.strictObject({
  receipt: z.strictObject({
    state: z.enum(["requested", "processing", "interrupted", "completed"]),
    requestedAt: timestamp, completedAt: timestamp.nullable(),
  }).refine(row => row.state === "completed"
    ? row.completedAt !== null && Date.parse(row.completedAt) >= Date.parse(row.requestedAt)
    : row.completedAt === null),
});

type Send = typeof fetch;
type Confirmation = { expectedOwnerId: string; code: string; confirmation: string; receipt: string };
type Action = { action: "send-code"; expectedOwnerId: string } | ({ action: "confirm" } & Confirmation)
  | { action: "read" | "retry"; receipt: string };

async function post(action: Action, send: Send, signal?: AbortSignal) {
  try {
    const timeout = AbortSignal.timeout(15_000);
    const response = await send(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
      cache: "no-store", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const body: unknown = await response.json().catch(() => null);
    signal?.throwIfAborted();
    return { status: response.status, body };
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

function checkAccount(response: Awaited<ReturnType<typeof post>>) {
  if (response?.status === 503 && z.strictObject({ error: z.literal(codesUnavailable) }).safeParse(response.body).success) {
    throw new EmailCodesUnavailable(codesUnavailable);
  }
  if (response?.status === 401) throw new Error("Sign in again to request account deletion.");
  if (response?.status === 409) {
    const conflict = z.object({ error: z.literal(existingRequest) }).safeParse(response.body);
    throw new Error(conflict.success ? existingRequest : accountChanged);
  }
}

export class EmailCodesUnavailable extends Error {}
export class UnconfirmedCodeDelivery extends Error {}
export class UnconfirmedDeletion extends Error {}

export async function sendDeletionCode(expectedOwnerId: string, send: Send = fetch) {
  if (!owner.safeParse(expectedOwnerId).success) throw new Error(accountChanged);
  const response = await post({ action: "send-code", expectedOwnerId }, send);
  checkAccount(response);
  const result = sent.safeParse(response?.body);
  if (response?.status !== 200 || !result.success) {
    throw new UnconfirmedCodeDelivery("PenPal couldn’t confirm delivery. Check your email before requesting another code.");
  }
  return result.data.codeLength;
}

async function getReceipt(action: "read" | "retry", receipt: string, send: Send, signal?: AbortSignal): Promise<AccountDeletionReceipt> {
  if (!token.safeParse(receipt).success) throw new Error("Open the private link from your account deletion request.");
  const response = await post({ action, receipt }, send, signal);
  if (response?.status === 404) throw new Error("Deletion receipt not found.");
  const result = receiptResponse.safeParse(response?.body);
  if (response?.status !== 200 || !result.success) {
    throw new Error(action === "retry" ? "PenPal couldn’t confirm the retry. Refresh the status before trying again."
      : "The receipt is temporarily unavailable. Refresh the status to try again.");
  }
  return result.data.receipt;
}

export function readAccountReceipt(receipt: string, signal?: AbortSignal, send: Send = fetch) {
  return getReceipt("read", receipt, send, signal);
}

export function retryAccountDeletion(receipt: string, send: Send = fetch) {
  return getReceipt("retry", receipt, send);
}

export async function confirmAccountDeletion(input: Confirmation, send: Send = fetch, codeLength: EmailCodeLength = 6) {
  const parsed = confirmation.safeParse(input);
  if (!parsed.success || emailCodeError(parsed.data.code, codeLength)) throw new Error("Check the verification code, confirmation and account before continuing.");
  const response = await post({ action: "confirm", ...parsed.data }, send);
  checkAccount(response);
  if (response?.status === 202 && requested.safeParse(response.body).success) return;
  if (response?.status === 400) throw new Error("The code could not be verified. Use the latest email or request a new code.");
  if (response && response.status >= 400 && response.status < 500 && response.status !== 408) {
    throw new Error("PenPal declined this request. Reload Data and privacy before continuing.");
  }

  // Confirmation may have been saved before the response was interrupted. Never resend the code.
  try { await readAccountReceipt(parsed.data.receipt, undefined, send); }
  catch { throw new UnconfirmedDeletion("PenPal couldn’t confirm this request. Check your private receipt before trying again."); }
}
