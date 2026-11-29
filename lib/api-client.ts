export async function projectRequest<T>(id: string, method: "POST" | "PATCH", input: unknown, signal?: AbortSignal) {
  const response = await fetch("/api/projects/" + id, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(typeof data?.error === "string" ? data.error : "That action did not complete. Try again.");
  }
  return data as T;
}
