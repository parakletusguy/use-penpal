import { parseReceipt, type RunListener } from "./etta-receipt.ts";

export class ProjectRequestError extends Error {
  constructor(message: string, readonly status: number, readonly retryable: boolean, readonly traceId?: string) {
    super(message);
  }
}

export async function projectRequest<T>(id: string, method: "POST" | "PATCH", input: unknown, signal?: AbortSignal) {
  return requestJson<T>("/api/projects/" + id, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
}

export async function requestJson<T>(path: string, options: RequestInit, onRun?: RunListener) {
  onRun?.(null);
  const response = await fetch(path, options);
  if (!options.signal?.aborted) onRun?.(parseReceipt(response.headers.get("X-PenPal-Etta")));
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new ProjectRequestError(
      typeof data?.error === "string" ? data.error : "That action did not complete. Try again.",
      response.status,
      typeof data?.retryable === "boolean" ? data.retryable : response.status === 429 || response.status >= 500,
      typeof data?.traceId === "string" ? data.traceId : undefined,
    );
  }
  return data as T;
}
