import { z } from "zod";

const endpoint = "/api/account/privacy";
const stamp = z.iso.datetime({ offset: true });
const receiptList = z.object({ receipts: z.array(z.object({
  id: z.uuid(), project_id: z.uuid(), project_created_at: stamp, requested_at: stamp,
  completed_at: stamp.nullable(), last_failed_at: stamp.nullable(),
})) });
const statusError = "Deletion status is temporarily unavailable. Refresh the status to try again.";
const requestTimeout = 15_000;
type Send = typeof fetch;
type Target = { id: string; created_at: string };

type Receipt = z.infer<typeof receiptList>["receipts"][number];

export function sameProject(a: Target, b: Target) {
  return a.id === b.id && a.created_at === b.created_at;
}

// A deletion receipt is permanent for this account. An interrupted read or an
// older poll must never remove a known request or undo its completion.
export function mergeReceipts(previous: Receipt[] | null, next: Receipt[] | null) {
  if (!next) return previous;
  if (!previous?.length) return next;
  const remaining = new Map(previous.map(row => [row.id, row]));
  const merged = next.map(row => {
    const known = remaining.get(row.id);
    remaining.delete(row.id);
    return known?.completed_at ? known : row;
  });
  return [...merged, ...remaining.values()];
}

// A submission can be accepted before the receipt can be read. Keep only the
// affected projects out of the pickers until each matching receipt arrives.
export function privacyScope<T extends Target>(projects: T[] | null, receipts: Receipt[] | null, submitted: Target[]) {
  const removed = new Set(receipts?.map(item => item.project_id + ":" + item.project_created_at));
  const unresolved = submitted.filter(item => !removed.has(item.id + ":" + item.created_at));
  for (const item of unresolved) removed.add(item.id + ":" + item.created_at);
  return {
    available: projects?.filter(item => !removed.has(item.id + ":" + item.created_at)) ?? null,
    unresolved,
    accountBlocked: !receipts || !!unresolved.length || receipts.some(item => !item.completed_at),
    accountRevision: receipts?.map(item => item.id).join(",") ?? "unknown",
  };
}

export type ActiveExport = { controller: AbortController; project: Target | null; revision: string };

export function expireExport(operation: ActiveExport, current: Target | null | undefined,
  accountBlocked: boolean, accountRevision: string) {
  const stale = operation.project
    ? !current || !sameProject(operation.project, current)
    : accountBlocked || operation.revision !== accountRevision;
  if (stale) operation.controller.abort();
  return stale;
}

export async function readReceipts(signal?: AbortSignal, send: Send = fetch) {
  try {
    // A stalled submission must not consume its read-only recovery window.
    const timeout = AbortSignal.timeout(requestTimeout);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await send(endpoint, { cache: "no-store", redirect: "error", signal: deadline });
    if (response.status === 200) {
      const body: unknown = await response.json();
      deadline.throwIfAborted();
      return receiptList.parse(body).receipts;
    }
  } catch {
    signal?.throwIfAborted();
    // Do not replace the last confirmed list with a partial or invalid response.
  }
  throw new Error(statusError);
}

type Action = { action: "feedback"; operationId: string; message: string }
  | { action: "retry-deletion"; requestId: string }
  | { action: "delete-project"; projectId: string; operationId: string; confirmation: "DELETE" };

async function post(action: Action, send: Send) {
  const signal = AbortSignal.timeout(requestTimeout);
  const response = await send(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action), cache: "no-store", redirect: "error", signal });
  const body: unknown = await response.json().catch(() => null);
  signal.throwIfAborted();
  const result = z.object({ status: z.string(), requestId: z.uuid().optional() }).safeParse(body);
  if (!result.success) return null;
  const { status, requestId } = result.data;
  if (action.action === "delete-project" && response.status === 202 && status === "requested") return requestId ?? null;
  if (action.action === "feedback" && response.status === 201 && status === "received") return true;
  if (action.action === "retry-deletion" && response.status === 200 && status === "completed") return true;
  return null;
}

export async function submitAction(action: Exclude<Action, { action: "delete-project" }>, send: Send = fetch) {
  const confirmed = await post(action, send).catch(() => null);
  if (!confirmed) throw new Error(action.action === "feedback" ? "Feedback could not be confirmed."
    : "Deletion could not be confirmed. Refresh the status before retrying.");
}

// A concurrent request for this project can return an existing receipt ID. Check the
// project incarnation too. Never replay a destructive request on a dropped connection.
export async function requestDeletion(target: Target, operationId: string, send: Send = fetch) {
  const id = await post({ action: "delete-project", projectId: target.id, operationId, confirmation: "DELETE" }, send)
    .catch(() => null);
  const receipts = await readReceipts(undefined, send).catch(() => null);
  const found = receipts?.some(row => row.project_id === target.id && row.project_created_at === target.created_at
    && row.id === (id ?? operationId));
  if (found) return receipts;
  if (id === operationId) return null; // Accepted, but status still needs a refresh.
  throw new Error("PenPal couldn’t confirm this request. Check deletion status before trying again.");
}
