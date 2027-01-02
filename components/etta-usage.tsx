"use client";

import Link from "next/link";
import { modelPauseSeconds, type AllowanceLimit, type ModelQuote } from "@/lib/etta-allowance";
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

const explanations: Record<AllowanceLimit, string> = {
  attempts: "Daily requests used up. The count resets at midnight UTC.",
  day: "This request needs more tokens than are available today. Try less text or check again after midnight UTC.",
  month: "This request needs more tokens than are available this month. Try less text or check again next month.",
};
const nearLimit: Record<AllowanceLimit, string> = {
  attempts: "Your daily request allowance is running low.",
  day: "This reservation would use most of your daily token allowance.",
  month: "This reservation would use most of your monthly token allowance.",
};
const number = new Intl.NumberFormat("en");

function UsageLink() {
  return <Link className="inline-link" href="/app/settings#model-title" target="_blank" rel="noreferrer">
    Plan and usage<span className="sr-only"> (opens in a new tab)</span>
  </Link>;
}

export function ReservationPreview({ quote }: { quote: ModelQuote }) {
  const { estimate, allowance } = quote;
  const warning = !allowance ? "Your current allowance is unavailable. PenPal will check before sending."
    : allowance.blocked ? explanations[allowance.blocked] : allowance.warning ? nearLimit[allowance.warning] : null;
  return <section aria-label="Estimated usage" className={"reservation-preview notice" + (warning ? " warning" : "")}>
    <strong>Estimated reservation · {number.format(estimate)} tokens</strong>
    {allowance && <p>At review, {number.format(allowance.day)} tokens available today and {number.format(allowance.month)} this month.
      {" "}{allowance.attempts} {allowance.attempts === 1 ? "request" : "requests"} left today.</p>}
    {warning && <p role="status">{warning}</p>}
    {!allowance?.blocked && <p>Sending uses one request. Confirmed usage replaces the estimate.</p>}
    <UsageLink />
  </section>;
}

function Usage({ run }: { run: EttaReceipt }) {
  const amount = run.state === "reported"
    ? run.tokens?.toLocaleString() + (run.tokens === 1 ? " token" : " tokens") : states[run.state];
  const cost = run.estimatedUsd;
  return <>
    {run.state === "limited" && <p className="notice warning" role="status">
      {run.limit ? explanations[run.limit] : "Allow " + modelPauseSeconds + " seconds between Etta requests. Check your remaining allowance if this continues."}
      {" "}<UsageLink />
    </p>}
    <details className="etta-usage profile-field-note">
      <summary>Etta usage · {amount}</summary>
      <p>{labels[run.task]} · {run.version}</p>
      <p>{cost === null ? "Provider cost estimate unavailable."
        : "Estimated provider cost · " + (cost > 0 && cost < 0.000001 ? "under $0.000001" : "$" + cost.toFixed(6))
          + " USD. For usage tracking only."}</p>
      <p>Trace ID · {run.traceId}</p>
    </details>
  </>;
}

export function useEttaUsage() {
  const [run, setRun] = useState<EttaReceipt | null>(null);
  return [run && <Usage key={run.traceId} run={run} />, setRun] as const;
}
