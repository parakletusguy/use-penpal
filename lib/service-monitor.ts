import "server-only";
import { after } from "next/server";
import { writer } from "@/lib/supabase";
import { recordSignal, signalRequest, type ModelObservation, type MonitoredService } from "@/lib/etta-monitor";

function schedule(service: MonitoredService, observation: ModelObservation) {
  try {
    const request = signalRequest(process.env.PENPAL_ETTA_ALERTS, service, observation);
    if (!request) return;
    after(() => recordSignal(request, async input => {
      const { data, error } = await writer().rpc("record_research_service_signal", input)
        .abortSignal(AbortSignal.timeout(2500));
      if (error) throw error;
      return data;
    }));
  } catch {
    console.error({ event: "etta.monitor.configuration", service });
  }
}

export function observeModel(observation: ModelObservation) {
  schedule("model", observation);
}

export function observeServiceFailure(service: Exclude<MonitoredService, "model">) {
  schedule(service, { failed: true, estimatedUsd: null, unpriced: false });
}
