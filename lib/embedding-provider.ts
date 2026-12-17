import { recordHttpRejection, reportedModelTokens, withEstimatedUsage, type ModelUsageGuard } from "./model-budget.ts";

export const embeddingModel = "text-embedding-3-small";
export const embeddingDimensions = 1536;

function isVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === embeddingDimensions &&
    value.every((part) => typeof part === "number" && Number.isFinite(Math.fround(part))) &&
    value.some((part) => Math.abs(part) >= 1e-20);
}

export async function requestEmbeddings(key: string, inputs: string[], signal: AbortSignal, guard?: ModelUsageGuard) {
  const body = JSON.stringify({ model: embeddingModel, input: inputs, dimensions: embeddingDimensions, encoding_format: "float" });
  return withEstimatedUsage(guard, embeddingModel, body, 0, async (report) => {
    const response = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body,
      cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    });
    if (!response.ok) {
      recordHttpRejection(response.status, report);
      throw new Error("Embedding provider unavailable.");
    }
    const result: { model?: unknown; data?: unknown; usage?: { total_tokens?: unknown } } = await response.json();
    const tokens = reportedModelTokens(result.usage?.total_tokens);
    if (tokens !== null) report({ outcome: "reported", units: tokens });
    if (result.model !== embeddingModel || !Array.isArray(result.data) || result.data.length !== inputs.length) {
      throw new Error("Invalid embedding response.");
    }
    const vectors: string[] = [];
    for (const item of result.data) {
      if (!item || !Number.isInteger(item.index) || item.index < 0 || item.index >= inputs.length ||
        vectors[item.index] || !isVector(item.embedding)) throw new Error("Invalid embedding response.");
      vectors[item.index] = JSON.stringify(item.embedding);
    }
    return { vectors, tokens };
  });
}
