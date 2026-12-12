import { z } from "zod";
import { recordHttpRejection, reportedModelTokens, withEstimatedUsage, type ModelUsageGuard } from "./model-budget.ts";

export const evidenceWritingModel = "gpt-6.1-terra";
const publicErrorCodes = new Set([
  "invalid_api_key", "model_not_found", "insufficient_quota", "rate_limit_exceeded",
  "invalid_json_schema", "unsupported_parameter", "unsupported_value",
]);
const messageOutput = z.array(z.object({ type: z.string(), content: z.array(z.object({
  type: z.string(), text: z.string().optional(),
})).optional() }));

export async function requestStructuredEvidence(
  key: string, signal: AbortSignal, task: {
    name: string;
    instructions: string[];
    input: object;
    schema: object;
    maxTokens: number;
  }, guard?: ModelUsageGuard,
) {
  const body = JSON.stringify({
    model: evidenceWritingModel,
    store: false,
    tools: [],
    reasoning: { effort: "none" },
    max_output_tokens: task.maxTokens,
    instructions: task.instructions.join(" "),
    input: JSON.stringify(task.input),
    text: { format: { type: "json_schema", name: task.name, strict: true, schema: task.schema } },
  });
  return withEstimatedUsage(guard, evidenceWritingModel, body, task.maxTokens, async (report) => {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), body,
    });
    if (!response.ok) {
      recordHttpRejection(response.status, report);
      const rejection: unknown = await response.json().catch(() => null);
      const parsed = z.object({ error: z.object({ code: z.string() }) }).safeParse(rejection);
      const code = parsed.success ? parsed.data.error.code : null;
      console.warn({
        event: "etta.model.provider_rejected", task: task.name, model: evidenceWritingModel,
        httpStatus: response.status, code: code && publicErrorCodes.has(code) ? code : null,
      });
      throw new Error("Evidence provider unavailable.");
    }
    const result: { status?: unknown; output?: unknown; usage?: { total_tokens?: unknown } } = await response.json();
    const tokens = reportedModelTokens(result.usage?.total_tokens);
    if (tokens !== null) report({ outcome: "reported", units: tokens });
    const messages = messageOutput.safeParse(result.output);
    if (result.status !== "completed" || !messages.success) throw new Error("Incomplete evidence response.");
    const outputs = messages.data.filter((item) => item.type === "message").flatMap((item) => item.content ?? []);
    if (outputs.length !== 1 || outputs[0].type !== "output_text" || !outputs[0].text) throw new Error("Incomplete evidence response.");
    return { value: JSON.parse(outputs[0].text) as unknown, tokens };
  });
}
