export type ModelTask = "evidence-search" | "claim-check" | "matrix-extraction" | "synthesis" | "writing-suggestion";
export type ModelUsage = { outcome: "reported"; units: number } | { outcome: "rejected"; units: 0 } | { outcome: "unconfirmed"; units: null };
export type ModelUsageGuard = <T>(model: string, estimate: number, execute: (report: (usage: ModelUsage) => void) => Promise<T>) => Promise<T>;

export class ModelBudgetExceeded extends Error {
  constructor() { super("The model usage limit was reached."); }
}

export function modelEstimate(requestBody: string, outputLimit: number) {
  // The UTF-8 transport size is a conservative input estimate for these tokenizers.
  return new TextEncoder().encode(requestBody).length + outputLimit + 1024;
}

export function reportedModelTokens(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647 ? value : null;
}

export function recordHttpRejection(status: number, report: (usage: ModelUsage) => void) {
  if ([400, 401, 403, 404, 413, 422, 429].includes(status)) report({ outcome: "rejected", units: 0 });
}

export function withEstimatedUsage<T>(guard: ModelUsageGuard | undefined, model: string, body: string, outputLimit: number,
  execute: (report: (usage: ModelUsage) => void) => Promise<T>) {
  return guard ? guard(model, modelEstimate(body, outputLimit), execute) : execute(() => undefined);
}
