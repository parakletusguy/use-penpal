import type { AllowanceLimit } from "./etta-allowance.ts";
import type { ModelTask } from "./etta-policy.ts";
export type { ModelTask } from "./etta-policy.ts";
export type ModelUsage = { outcome: "reported"; units: number } | { outcome: "rejected"; units: 0 } | { outcome: "unconfirmed"; units: null };
type Report = (usage: ModelUsage, breakdown?: unknown) => void;
export type ModelUsageGuard = <T>(model: string, estimate: number, execute: (report: Report) => Promise<T>, intent: ModelTask) => Promise<T>;

export class ModelBudgetExceeded extends Error {
  readonly limit?: AllowanceLimit;
  constructor(limit?: AllowanceLimit) {
    super("The model usage limit was reached.");
    this.limit = limit;
  }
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

export function withEstimatedUsage<T>(guard: ModelUsageGuard, intent: ModelTask, model: string, body: string, outputLimit: number,
  execute: (report: Report) => Promise<T>) {
  return guard(model, modelEstimate(body, outputLimit), execute, intent);
}
