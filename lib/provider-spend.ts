import { z } from "zod";
import { benchmarkId } from "./benchmark-deployment.ts";
import { ettaPlans, type ModelTask } from "./etta-policy.ts";
import type { ModelUsage } from "./model-budget.ts";

// Accept no more than six decimal places. Convert decimal digits before arithmetic
// so a rounding error at a boundary cannot inadvertently increase the allowance.
function micros(value: number) {
  const parts = /^(\d+)(?:\.(\d{1,6}))?$/.exec(String(value));
  if (!parts) return NaN;
  return Number(parts[1]) * 1_000_000 + Number((parts[2] ?? "").padEnd(6, "0"));
}
const amount = z.number().nonnegative().max(1_000_000).transform(micros).pipe(z.int().nonnegative());
const positive = amount.pipe(z.int().positive());
const settings = z.strictObject({
  project: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  tasks: z.array(z.enum(Object.keys(ettaPlans) as ModelTask[])).min(1).max(Object.keys(ettaPlans).length),
  monthlyUsd: positive, alertUsd: z.array(positive).min(1).max(10),
}).refine(s => new Set(s.tasks).size === s.tasks.length &&
  s.alertUsd.every((a, i) => a < s.monthlyUsd && (!i || a > s.alertUsd[i - 1])));
const textRate = z.strictObject({ input: positive, cachedInput: amount, output: positive });
const embeddingRate = z.strictObject({ input: positive });

const reviewDatabase = "rftwytllryzfxpjihhmh.supabase.co";
const reviewLimitMicros = 20_000_000;
type Target = { deployment?: string; databaseUrl?: string };

export function providerPolicy(task: ModelTask, config: string | undefined, rates: string | undefined,
  target: Target = {}) {
  if (!config || !rates || !Object.hasOwn(ettaPlans, task)) return null;
  try {
    const policy = settings.parse(JSON.parse(config));
    if (!policy.tasks.includes(task)) return null;
    // Use the server's deployment and the same database URL as the reservation writer.
    // Neither a missing half of the pair nor a broader task list can open the review budget.
    const benchmark = benchmarkId(target.deployment);
    const database = target.databaseUrl ? new URL(target.databaseUrl) : null;
    if (benchmark || database?.hostname.replace(/\.$/, "") === reviewDatabase) {
      if (!benchmark || database?.href !== "https://" + reviewDatabase + "/" ||
          task !== "claim-check" || policy.tasks.length !== 1 || policy.monthlyUsd > reviewLimitMicros) return null;
    }
    const model = ettaPlans[task].model;
    const table = JSON.parse(rates);
    if (!Object.hasOwn(table, model)) return null;
    const rate = task === "evidence-search"
      ? { ...embeddingRate.parse(table[model]), cachedInput: 0, output: 0 }
      : textRate.parse(table[model]);
    return { project: policy.project, task, rate, limit: policy.monthlyUsd, alerts: policy.alertUsd };
  } catch {
    return null;
  }
}

type Policy = NonNullable<ReturnType<typeof providerPolicy>>;
function charge(input: number, cached: number, output: number, { rate }: Policy) {
  const value = BigInt(input) * BigInt(rate.input) + BigInt(cached) * BigInt(rate.cachedInput)
    + BigInt(output) * BigInt(rate.output);
  return Number((value + 999_999n) / 1_000_000n);
}

export function providerHold(policy: Policy, units: number) {
  if (!Number.isSafeInteger(units) || units < 1 || units > 2_000_000) throw new Error("Invalid model estimate.");
  const maximum = Math.max(policy.rate.input, policy.rate.cachedInput, policy.rate.output);
  return Number((BigInt(units) * BigInt(maximum) + 999_999n) / 1_000_000n);
}

export function providerCharge(policy: Policy, usage: ModelUsage, details: unknown) {
  if (usage.outcome === "rejected") return 0;
  if (usage.outcome === "unconfirmed" || !details || typeof details !== "object") return null;
  const counts = details as { prompt_tokens?: unknown; input_tokens?: unknown; output_tokens?: unknown;
    input_tokens_details?: { cached_tokens?: unknown } };
  const embedding = policy.task === "evidence-search";
  const input = embedding ? counts.prompt_tokens : counts.input_tokens;
  const output = embedding ? 0 : counts.output_tokens;
  const cached = embedding ? 0 : counts.input_tokens_details?.cached_tokens;
  const valid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!valid(input) || !valid(output) || !valid(cached) || cached > input || input + output !== usage.units) return null;
  const actual = charge(input - cached, cached, output, policy);
  return usage.units > 0 && actual === 0 ? null : actual;
}
