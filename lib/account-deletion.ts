import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { AccountDeletionReceipt } from "@/lib/deletion-receipt";
import { writer } from "@/lib/supabase";

const table = "research_account_deletions";
export const accountDeletionEnabled = () => process.env.PENPAL_ACCOUNT_DELETION_ENABLED === "1";
export const receiptDigest = (token: string) => createHash("sha256").update(token).digest("hex");

export async function requestedAccountDeletion(ownerId: string, hash: string) {
  const { data, error } = await writer().from(table).select("receipt_hash")
    .eq("pending_owner_id", ownerId).maybeSingle();
  if (error) throw error;
  if (!data) return "none";
  return data.receipt_hash === hash ? "same" : "another";
}

export async function recordAccountDeletion(ownerId: string, hash: string) {
  const { error } = await writer().from(table).insert({ pending_owner_id: ownerId, receipt_hash: hash });
  if (!error) return "same";
  if (error.code === "23505") {
    const status = await requestedAccountDeletion(ownerId, hash);
    if (status !== "none") return status;
  }
  throw error;
}

export async function readAccountDeletion(hash: string): Promise<AccountDeletionReceipt | null> {
  const { data, error } = await writer().from(table)
    .select("requested_at,completed_at,last_failed_at,leased_until").eq("receipt_hash", hash).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const leasedUntil = data.leased_until ? Date.parse(data.leased_until) : null;
  const state = data.completed_at ? "completed"
    : leasedUntil !== null && leasedUntil > Date.now() ? "processing"
    : data.last_failed_at || leasedUntil !== null ? "interrupted" : "requested";
  return { requestedAt: data.requested_at, completedAt: data.completed_at, state };
}

export async function processAccountDeletion(hash: string) {
  const client = writer();
  const attemptId = randomUUID();
  const { data: ownerId, error: claimError } = await client.rpc("claim_research_account_deletion", {
    p_receipt_hash: hash, p_attempt_id: attemptId,
  });
  if (claimError) throw claimError;
  if (typeof ownerId !== "string") return;

  let completed = false;
  try {
    const { error } = await client.auth.admin.deleteUser(ownerId, false);
    completed = !error || error.code === "user_not_found";
  } catch {
    // The receipt remains retryable if the Auth response is interrupted.
  }
  const { error: finishError } = await client.rpc("finish_research_account_deletion", {
    p_receipt_hash: hash, p_attempt_id: attemptId, p_completed: completed,
  });
  if (finishError) throw finishError;
}
