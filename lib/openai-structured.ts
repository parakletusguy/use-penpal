import { z } from "zod";
import { modelEstimate, recordHttpRejection, reportedModelTokens, withEstimatedUsage, type ModelUsageGuard } from "./model-budget.ts";

import { evidenceWritingModel, structuredPlan, type StructuredTask } from "./etta-policy.ts";
export { evidenceWritingModel };
const publicErrorCodes = new Set([
  "invalid_api_key", "model_not_found", "insufficient_quota", "rate_limit_exceeded",
  "invalid_json_schema", "unsupported_parameter", "unsupported_value",
]);
// Etta requests no tools. Validate the full output before reading any answer.
const messageOutput = z.array(z.discriminatedUnion("type", [
  z.object({ type: z.literal("reasoning"), status: z.literal("completed").optional() }),
  z.object({
    type: z.literal("message"), role: z.literal("assistant"), status: z.literal("completed"),
    content: z.tuple([z.object({ type: z.literal("output_text"), text: z.string().min(1) })]),
  }),
]));

type StructuredRequest = {
  skill: StructuredTask;
  instructions: string[];
  input: object;
  schema: object;
};

function prepareEvidenceRequest(task: StructuredRequest) {
  const plan = structuredPlan(task.skill, task.input);
  const body = JSON.stringify({
    model: evidenceWritingModel,
    store: false,
    tools: plan.tools,
    reasoning: { effort: "none" },
    max_output_tokens: plan.maxTokens,
    instructions: task.instructions.join(" "),
    input: JSON.stringify(task.input),
    text: { format: { type: "json_schema", name: plan.name, strict: true, schema: task.schema } },
  });
  return { body, plan };
}

export function estimateStructuredRequest(task: StructuredRequest) {
  const { body, plan } = prepareEvidenceRequest(task);
  return modelEstimate(body, plan.maxTokens);
}

export async function requestStructuredEvidence(
  key: string, signal: AbortSignal, task: StructuredRequest, guard: ModelUsageGuard,
) {
  const { body, plan } = prepareEvidenceRequest(task);
  return withEstimatedUsage(guard, task.skill, evidenceWritingModel, body, plan.maxTokens, async (report) => {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(plan.timeoutMs)]), body,
    });
    if (!response.ok) {
      recordHttpRejection(response.status, report);
      const rejection: unknown = await response.json().catch(() => null);
      const parsed = z.object({ error: z.object({ code: z.string() }) }).safeParse(rejection);
      const code = parsed.success ? parsed.data.error.code : null;
      console.warn({
        event: "etta.model.provider_rejected", task: plan.name, model: evidenceWritingModel,
        httpStatus: response.status, code: code && publicErrorCodes.has(code) ? code : null,
      });
      throw new Error("Evidence provider unavailable.");
    }
    const result: { status?: unknown; output?: unknown; usage?: { total_tokens?: unknown } } = await response.json();
    const tokens = reportedModelTokens(result.usage?.total_tokens);
    if (tokens !== null) report({ outcome: "reported", units: tokens }, result.usage);
    const messages = messageOutput.safeParse(result.output);
    if (result.status !== "completed" || !messages.success) throw new Error("Incomplete evidence response.");
    const answers = messages.data.filter((item) => item.type === "message");
    if (answers.length !== 1 || answers[0] !== messages.data.at(-1)) throw new Error("Incomplete evidence response.");
    return { value: JSON.parse(answers[0].content[0].text) as unknown, tokens };
  });
}
