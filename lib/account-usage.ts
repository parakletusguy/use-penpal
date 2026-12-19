import "server-only";
import { requestAllowance } from "@/lib/etta-allowance";
import { observeModel } from "@/lib/service-monitor";
import { scopedModelGuard } from "@/lib/etta-run";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ModelBudgetExceeded, type ModelTask, type ModelUsage, type ModelUsageGuard } from "@/lib/model-budget";
import { writer } from "@/lib/supabase";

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

export function modelBudget(ownerId: string, task: ModelTask, signal: AbortSignal): ModelUsageGuard {
  return scopedModelGuard(task, async (model, estimate, execute) => {
    signal.throwIfAborted();
    const admin = writer();
    const id = randomUUID();
    const reserved = await admin.rpc("reserve_research_model_usage", { p_owner_id: ownerId, p_id: id, p_model: model, p_task: task, p_units: estimate });
    if (reserved.error) throw reserved.error;
    if (reserved.data === "limited") {
      const current = await checkAllowance(ownerId, estimate, signal);
      throw new ModelBudgetExceeded(current?.blocked ?? undefined);
    }
    if (reserved.data !== "reserved") throw new Error("Model usage could not be reserved.");
    let result: ModelUsage = { outcome: "rejected", units: 0 };
    try {
      signal.throwIfAborted();
      result = { outcome: "unconfirmed", units: null };
      return await execute((usage) => { result = usage; });
    } finally {
      const settle = async () => {
        const { data, error } = await admin.rpc("settle_research_model_usage", { p_owner_id: ownerId, p_id: id,
          p_outcome: result.outcome, p_units: result.units }).abortSignal(AbortSignal.timeout(2500));
        return !error && data === true;
      };
      if (!await settle().catch(() => false) && !await settle().catch(() => false)) {
        console.error({ event: "etta.model.settlement_pending", reservation: id, task, model });
      }
      if (result.units !== null && result.units > estimate) console.warn({ event: "etta.model.estimate_exceeded", reservation: id, task, model });
    }
  }, observeModel);
}
