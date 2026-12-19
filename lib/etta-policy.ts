// Only these server-defined model operations can be planned. Model output cannot request tools.
export const evidenceWritingModel = "gpt-6.1-terra";
export const embeddingModel = "text-embedding-3-small";

const structured = { model: evidenceWritingModel, timeoutMs: 15_000, tools: [] } as const;
export const ettaPlans = {
  "claim-check": { ...structured, version: "claim-support-v1", name: "claim_support",
    fields: ["claim", "access", "evidence", "reasonLabels"], maxTokens: 400 },
  "matrix-extraction": { ...structured, version: "matrix-excerpt-v1", name: "matrix_excerpt",
    fields: ["field", "purpose", "passages"], maxTokens: 400 },
  "synthesis": { ...structured, version: "thematic-synthesis-v1", name: "thematic_synthesis",
    fields: ["query", "themes", "followUps", "passages"], maxTokens: 1800 },
  "writing-suggestion": { ...structured, version: "selected-writing-v2", name: "writing_suggestion",
    fields: ["selection", "context", "sourceTitles", "abstract"], maxTokens: 850 },
  "evidence-search": { model: embeddingModel, timeoutMs: 8_000, tools: [],
    version: "meaning-search-v1", maxTokens: 0, maxInputs: 25 },
} as const;
export type ModelTask = keyof typeof ettaPlans;
export type StructuredTask = Exclude<ModelTask, "evidence-search">;

export function structuredPlan(task: StructuredTask, input: object) {
  const plan = ettaPlans[task];
  if (!Object.hasOwn(ettaPlans, task) || !plan.fields ||
      Object.keys(input).length !== plan.fields.length ||
      !plan.fields.every(field => Object.hasOwn(input, field) && Reflect.get(input, field) !== undefined)) {
    throw new Error("Unexpected Etta request context.");
  }
  return plan;
}
