import { z } from "zod";
import { allowanceLimits } from "./etta-allowance.ts";
import { ettaPlans, type ModelTask } from "./etta-policy.ts";

const schema = z.strictObject({
  traceId: z.uuidv4(),
  task: z.enum(Object.keys(ettaPlans) as ModelTask[]),
  version: z.string(),
  state: z.enum(["reported", "rejected", "unconfirmed", "not-sent", "limited"]),
  limit: z.enum(allowanceLimits).optional(),
  tokens: z.int().nonnegative().nullable(),
  estimatedUsd: z.number().nonnegative().nullable(),
}).refine(r => (!r.limit || r.state === "limited") && r.version === ettaPlans[r.task].version &&
  (r.state === "reported" ? r.tokens !== null :
    r.estimatedUsd === null && r.tokens === (r.state === "rejected" ? 0 : null)));

export type EttaReceipt = z.infer<typeof schema>;
export type RunListener = (receipt: EttaReceipt | null) => void;

export function parseReceipt(value: string | null): EttaReceipt | null {
  if (!value || value.length > 512) return null;
  try {
    return schema.parse(JSON.parse(value));
  } catch { return null; }
}
