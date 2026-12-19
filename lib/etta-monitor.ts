import { z } from "zod";
import { randomUUID } from "node:crypto";

export type MonitoredService = "model" | "openalex" | "crossref" | "analysis" | "scanner";
export type ModelObservation = { failed: boolean; estimatedUsd: number | null; unpriced: boolean };
const config = z.strictObject({
  errorsPer15Minutes: z.number().int().positive().max(2147483647).optional(),
  dailyUsd: z.number().positive().optional(),
}).refine(rule => rule.errorsPer15Minutes !== undefined || rule.dailyUsd !== undefined);
const alerts = z.array(z.strictObject({
  metric: z.enum(["errors", "estimated_usd", "unpriced"]),
  startsAt: z.iso.datetime({ offset: true }),
})).max(3);

export function signalRequest(value: string | undefined, service: MonitoredService, observation: ModelObservation) {
  if (!value?.trim()) return null;
  const policy = config.parse(JSON.parse(value));
  const { failed, estimatedUsd, unpriced } = observation;
  const trackFailure = failed && policy.errorsPer15Minutes !== undefined;
  const trackSpend = service === "model" && policy.dailyUsd !== undefined && (unpriced || (estimatedUsd ?? 0) > 0);
  if (!trackFailure && !trackSpend) return null;
  return {
    p_event_key: randomUUID(), p_service: service, p_failed: failed,
    p_estimated_usd: trackSpend ? estimatedUsd : null, p_unpriced: trackSpend && unpriced,
    p_daily_usd: policy.dailyUsd ?? null, p_error_count: policy.errorsPer15Minutes ?? null,
  };
}
export type SignalRequest = NonNullable<ReturnType<typeof signalRequest>>;

export async function recordSignal(input: SignalRequest, send: (payload: SignalRequest) => Promise<unknown>) {
  try {
    const fired = alerts.parse(await send(input));
    for (const { metric, startsAt } of fired) {
      const threshold = metric === "errors" ? input.p_error_count : metric === "estimated_usd" ? input.p_daily_usd : 1;
      console.warn({ event: "etta.alert", metric, startsAt, service: input.p_service, threshold });
    }
  } catch {
    // Never copy exception messages, provider payloads or environment values into operational logs.
    console.error({ event: "etta.monitor.unavailable", service: input.p_service });
  }
}
