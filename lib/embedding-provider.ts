export const embeddingModel = "text-embedding-3-small";
export const embeddingDimensions = 1536;

function isVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === embeddingDimensions &&
    value.every((part) => typeof part === "number" && Number.isFinite(Math.fround(part))) &&
    value.some((part) => Math.abs(part) >= 1e-20);
}

export async function requestEmbeddings(key: string, inputs: string[], signal: AbortSignal) {
  const response = await fetch("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ model: embeddingModel, input: inputs, dimensions: embeddingDimensions, encoding_format: "float" }),
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
  if (!response.ok) throw new Error("Embedding provider unavailable.");
  const result: { model?: unknown; data?: unknown; usage?: { total_tokens?: unknown } } = await response.json();
  if (result.model !== embeddingModel || !Array.isArray(result.data) || result.data.length !== inputs.length) {
    throw new Error("Invalid embedding response.");
  }
  const vectors: string[] = [];
  for (const item of result.data) {
    if (!item || !Number.isInteger(item.index) || item.index < 0 || item.index >= inputs.length ||
      vectors[item.index] || !isVector(item.embedding)) throw new Error("Invalid embedding response.");
    vectors[item.index] = JSON.stringify(item.embedding);
  }
  const tokens = result.usage?.total_tokens;
  return { vectors, tokens: typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null };
}
