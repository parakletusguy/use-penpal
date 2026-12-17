"use client";

import { useState } from "react";
import type { EttaReceipt } from "@/lib/etta-receipt";

const labels = {
  "claim-check": "Claim check", "matrix-extraction": "Matrix excerpt",
  "synthesis": "Thematic synthesis", "writing-suggestion": "Writing suggestion",
  "evidence-search": "Meaning search",
};
const states = {
  "not-sent": "Request stopped before dispatch", limited: "Usage limit reached",
  rejected: "Provider declined the request", unconfirmed: "Token count unconfirmed",
};

function Usage({ run }: { run: EttaReceipt }) {
  const amount = run.state === "reported"
    ? run.tokens?.toLocaleString() + (run.tokens === 1 ? " token" : " tokens") : states[run.state];
  const cost = run.estimatedUsd;
  return <details className="etta-usage profile-field-note">
    <summary>Etta usage · {amount}</summary>
    <p>{labels[run.task]} · {run.version}</p>
    <p>{cost === null ? "Provider cost estimate unavailable."
      : "Estimated provider cost · " + (cost > 0 && cost < 0.000001 ? "under $0.000001" : "$" + cost.toFixed(6))
        + " USD. For usage tracking only."}</p>
    <p>Trace ID · {run.traceId}</p>
  </details>;
}

export function useEttaUsage() {
  const [run, setRun] = useState<EttaReceipt | null>(null);
  return [run && <Usage key={run.traceId} run={run} />, setRun] as const;
}
