import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ModelObservation } from "./etta-monitor.ts";
import type { AllowanceLimit } from "./etta-allowance.ts";
import { ettaPlans, type ModelTask } from "./etta-policy.ts";
import { ModelBudgetExceeded, type ModelUsage, type ModelUsageGuard } from "./model-budget.ts";

type State = "limited" | "not-sent" | ModelUsage["outcome"];
type Run = { traceId: string; task: ModelTask; started: number; state: State; limit?: AllowanceLimit; tokens: number | null; estimatedUsd: number | null };
type Observer = (observation: ModelObservation) => void;
type Scope = { allowed: readonly ModelTask[]; signal: AbortSignal; run?: Run; closed: boolean;
  failed?: boolean; observe?: Observer };
const requests = new AsyncLocalStorage<Scope>();

// Estimate only when configured for this exact model and the reported breakdown reconciles.
// Rates are in USD per million tokens. No exchange rate, retail price or customer charge is implied.
export function estimateUsd(task: ModelTask, total: number, details: unknown, rates?: string) {
  if (!rates || !details || typeof details !== "object") return null;
  const counts = details as { input_tokens?: number; output_tokens?: number; prompt_tokens?: number;
    input_tokens_details?: { cached_tokens?: number } };
  const embedding = task === "evidence-search";
  const input = embedding ? counts.prompt_tokens : counts.input_tokens;
  const output = embedding ? 0 : counts.output_tokens;
  const cached = embedding ? 0 : counts.input_tokens_details?.cached_tokens;
  const valid = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (!valid(input) || !valid(output) || !valid(cached) || cached > input || input + output !== total) return null;
  try {
    const rate = JSON.parse(rates)[ettaPlans[task].model];
    const amounts = [input - cached, cached, output];
    const prices = [rate.input, rate.cachedInput, rate.output];
    let cost = 0;
    for (const [index, count] of amounts.entries()) {
      if (!count) continue;
      const price: unknown = prices[index];
      if (typeof price !== "number" || !Number.isFinite(price) || price < 0) return null;
      cost += count * price;
    }
    // A zero estimate on positive usage keeps its provider hold until reconciled.
    if (total > 0 && cost === 0) return null;
    return Number.isFinite(cost) ? cost / 1_000_000 : null;
  } catch { return null; }
}

export function scopedModelGuard(task: ModelTask, reserve: ModelUsageGuard, observe?: Observer): ModelUsageGuard {
  return async (model, estimate, execute, intent) => {
    const scope = requests.getStore();
    if (!scope || scope.closed || scope.run || !scope.allowed.includes(task) || intent !== task ||
        model !== ettaPlans[task].model || !Number.isSafeInteger(estimate) || estimate <= 0) {
      throw new Error("Etta operation outside the approved request scope.");
    }
    scope.signal.throwIfAborted();
    const run: Run = { traceId: randomUUID(), task, started: performance.now(), state: "not-sent", tokens: null, estimatedUsd: null };
    scope.run = run;
    scope.observe = observe;
    try {
      return await reserve(model, estimate, async report => {
        scope.signal.throwIfAborted();
        run.state = "unconfirmed";
        const result = await execute((usage, breakdown) => {
          report(usage, breakdown);
          run.state = usage.outcome;
          run.tokens = usage.units;
          if (usage.outcome === "reported") {
            run.estimatedUsd = estimateUsd(task, usage.units, breakdown, process.env.PENPAL_ETTA_RATES_USD_PER_MILLION);
          }
        });
        scope.signal.throwIfAborted();
        return result;
      }, intent);
    } catch (error) {
      if (error instanceof ModelBudgetExceeded) {
        run.state = "limited";
        run.limit = error.limit;
      } else scope.failed = true;
      throw error;
    }
  };
}

// A failed meaning search can still return HTTP 200 with valid keyword matches.
export function markModelFailure() {
  const scope = requests.getStore();
  if (scope?.run && !scope.closed) scope.failed = true;
}

// A request can dispatch at most one authorised model call, after the route's owner and consent checks.
// Deterministic reads, manual corrections and idempotent replays do not incur a new usage record.
export function withEttaRequest<C, R extends Response>(allowed: readonly ModelTask[],
  handler: (request: Request, context: C) => Promise<R>) {
  return async (request: Request, context: C): Promise<R> => {
    const scope: Scope = { allowed, signal: request.signal, closed: false };
    return requests.run(scope, async () => {
      let response: R | undefined;
      try {
        response = await handler(request, context);
        return response;
      } finally {
        scope.closed = true;
        if (scope.run) {
          const { traceId, task, started, state, tokens, estimatedUsd } = scope.run;
          const { version, model } = ettaPlans[task];
          const receipt = { traceId, task, version, state, tokens, estimatedUsd, limit: scope.run.limit };
          response?.headers.set("X-PenPal-Etta", JSON.stringify(receipt));
          const cancelled = request.signal.aborted;
          const failed = !cancelled && state !== "limited" &&
            (scope.failed === true || state === "rejected" || !response || response.status >= 500);
          console.info({ event: "etta.run", ...receipt, model, elapsedMs: Math.round(performance.now() - started),
            httpStatus: response?.status ?? null, cancelled, failed });
          if (state !== "limited") {
            // Report a billed response even when validation failed or the client disconnected.
            const unpriced = state === "unconfirmed" || (state === "reported" && tokens !== 0 && estimatedUsd === null);
            try { scope.observe?.({ failed, estimatedUsd, unpriced }); }
            catch { console.error({ event: "etta.monitor.unavailable", service: "model" }); }
          }
        }
      }
    });
  };
}
