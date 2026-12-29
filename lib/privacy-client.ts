import { z } from "zod";

const endpoint = "/api/account/privacy";
const stamp = z.iso.datetime({ offset: true });
const receiptList = z.object({ receipts: z.array(z.object({
  id: z.uuid(), project_id: z.uuid(), project_created_at: stamp, requested_at: stamp,
  completed_at: stamp.nullable(), last_failed_at: stamp.nullable(),
})) });
const statusError = "Deletion status is temporarily unavailable. Refresh the status to try again.";
type Send = typeof fetch;
type Target = { id: string; created_at: string };

type Receipt = z.infer<typeof receiptList>["receipts"][number];

export function sameProject(a: Target, b: Target) {
  return a.id === b.id && a.created_at === b.created_at;
}

// A request can be accepted before its receipt can be read. Keep that project
// out of new downloads until status is known, including after a lost response.
export function privacyScope<T extends Target>(projects: T[] | null, receipts: Receipt[] | null, submitting: Target | null) {
  const removed = new Set(receipts?.map(item => item.project_id + ":" + item.project_created_at));
  if (submitting) removed.add(submitting.id + ":" + submitting.created_at);
  return {
    available: projects?.filter(item => !removed.has(item.id + ":" + item.created_at)) ?? null,
    accountBlocked: !!submitting || !!receipts?.some(item => !item.completed_at),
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
    const response = await send(endpoint, { cache: "no-store", signal });
    if (response.status === 200) return receiptList.parse(await response.json()).receipts;
  } catch {
    // Do not replace the last confirmed list with a partial or invalid response.
  }
  throw new Error(statusError);
}

type Action = { action: "feedback"; operationId: string; message: string }
  | { action: "retry-deletion"; requestId: string }
  | { action: "delete-project"; projectId: string; operationId: string; confirmation: "DELETE" };

async function post(action: Action, send: Send) {
  const response = await send(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action) });
  const body: unknown = await response.json().catch(() => null);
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
