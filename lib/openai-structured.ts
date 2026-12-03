import { z } from "zod";

export const evidenceWritingModel = "gpt-6.1-terra";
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
  },
) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    body: JSON.stringify({
      model: evidenceWritingModel,
      store: false,
      tools: [],
      reasoning: { effort: "none" },
      max_output_tokens: task.maxTokens,
      instructions: task.instructions.join(" "),
      input: JSON.stringify(task.input),
      text: { format: { type: "json_schema", name: task.name, strict: true, schema: task.schema } },
    }),
  });
  if (!response.ok) throw new Error("Evidence provider unavailable.");
  const result: { status?: unknown; output?: unknown; usage?: { total_tokens?: unknown } } = await response.json();
  const messages = messageOutput.safeParse(result.output);
  if (result.status !== "completed" || !messages.success) throw new Error("Incomplete evidence response.");
  const outputs = messages.data.filter((item) => item.type === "message").flatMap((item) => item.content ?? []);
  if (outputs.length !== 1 || outputs[0].type !== "output_text" || !outputs[0].text) {
    throw new Error("Incomplete evidence response.");
  }
  const total = result.usage?.total_tokens;
  const tokens = typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : null;
  return { value: JSON.parse(outputs[0].text) as unknown, tokens };
}
