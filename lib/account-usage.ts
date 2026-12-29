import "server-only";
import { requestAllowance } from "@/lib/etta-allowance";
import { observeModel } from "@/lib/service-monitor";
import { scopedModelGuard } from "@/lib/etta-run";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ModelBudgetExceeded, type ModelTask, type ModelUsage, type ModelUsageGuard } from "@/lib/model-budget";
import { writer } from "@/lib/supabase";
import { providerDatabaseReady } from "@/lib/provider-readiness";
import { providerCharge, providerHold, providerPolicy } from "./provider-spend.ts";

const count = z.number().int().nonnegative();
const timestamp = z.iso.datetime({ offset: true });
const windowSchema = z.object({ limit: count.positive(), reported: count, reserved: count, unconfirmed: count, resetsAt: timestamp });
const usageSchema = z.object({ plan: z.enum(["free", "researcher", "cohort"]), expiresAt: timestamp.nullable(),
  day: windowSchema, month: windowSchema, discoveryAttempts: count, evidenceAttempts: count });

export async function readAccountUsage(ownerId: string, signal?: AbortSignal) {
  const query = writer().rpc("read_research_account_usage", { p_owner_id: ownerId });
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw error;
  return usageSchema.parse(data);
}

export async function checkAllowance(ownerId: string, estimate: number, signal: AbortSignal) {
  try {
    const usage = await readAccountUsage(ownerId, AbortSignal.any([signal, AbortSignal.timeout(2000)]));
    return requestAllowance(usage, estimate);
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

const reservation = z.strictObject({
  status: z.enum(["reserved", "limited", "provider-limited", "invalid"]),
  alerts: z.array(z.int().positive()).max(10),
});
function configuredPolicy(task: ModelTask) {
  return providerPolicy(task, process.env.PENPAL_ETTA_PROVIDER_BUDGET, process.env.PENPAL_ETTA_RATES_USD_PER_MILLION, {
    deployment: process.env.VERCEL_URL, databaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  });
}
export async function enabledModelTask(task: ModelTask) {
  return Boolean(process.env.OPENAI_API_KEY?.trim() && configuredPolicy(task)) && await providerDatabaseReady("etta");
}

export function modelBudget(ownerId: string, task: ModelTask, signal: AbortSignal): ModelUsageGuard {
  return scopedModelGuard(task, async (model, estimate, execute) => {
    signal.throwIfAborted();
    const policy = configuredPolicy(task);
    if (!policy || !await providerDatabaseReady("etta")) {
      throw new Error("Etta provider access is not configured for this task.");
    }
    signal.throwIfAborted();
    const admin = writer();
    const id = randomUUID();
    const hold = providerHold(policy, estimate);
    const reserved = await admin.rpc("reserve_etta_provider_usage", {
      p_owner_id: ownerId, p_id: id, p_model: model, p_task: task, p_units: estimate,
      p_project: policy.project, p_limit_micros: policy.limit, p_hold_micros: hold, p_alert_micros: policy.alerts,
    });
    if (reserved.error) throw reserved.error;
    const { status, alerts } = reservation.parse(reserved.data);
    if (status === "provider-limited") {
      console.warn({ event: "etta.provider.limit", task });
      throw new Error("Shared Etta budget unavailable.");
    }
    if (status === "limited") {
      const current = await checkAllowance(ownerId, estimate, signal);
      throw new ModelBudgetExceeded(current?.blocked ?? undefined);
    }
    if (status !== "reserved") throw new Error("Model usage could not be reserved.");
    for (const threshold of alerts) console.warn({ event: "etta.alert", metric: "monthly_reserved_usd",
      service: "model", threshold: threshold / 1_000_000 });
    let details: unknown;
    let result: ModelUsage = { outcome: "rejected", units: 0 };
    try {
      signal.throwIfAborted();
      result = { outcome: "unconfirmed", units: null };
      return await execute((usage, breakdown) => { result = usage; details = breakdown; });
    } finally {
      const actual = providerCharge(policy, result, details);
      if (actual === null || actual > hold) console.warn({ event: "etta.provider.reconcile", task,
        reason: actual === null ? "unconfirmed-cost" : "above-hold" });
      const settle = async () => {
        const { data, error } = await admin.rpc("settle_etta_provider_usage", { p_owner_id: ownerId, p_id: id,
          p_project: policy.project, p_outcome: result.outcome, p_units: result.units, p_actual_micros: actual,
        }).abortSignal(AbortSignal.timeout(2500));
        return !error && data === true;
      };
      if (!await settle().catch(() => false) && !await settle().catch(() => false)) {
        console.error({ event: "etta.model.settlement_pending", reservation: id, task, model });
      }
      if (result.units !== null && result.units > estimate) console.warn({ event: "etta.model.estimate_exceeded", reservation: id, task, model });
    }
  }, observeModel);
}
