import Link from "next/link";
import { AppHeader } from "@/components/shell";
import { availableTokens, dailyModelAttempts, modelPauseSeconds, usageWarningRatio } from "@/lib/etta-allowance";
import { readAccountUsage } from "@/lib/account-usage";
import { hasBillingSubscription } from "@/lib/billing";
import { testSettings } from "@/lib/paystack";
import { discoveryAttemptLimit } from "@/lib/discovery-search";
import { pilotEnabled, readPilotEnrollment } from "@/lib/pilot";
import { requireSession } from "@/lib/supabase";

export const metadata = { title: "Plan and usage" };

const number = new Intl.NumberFormat("en");
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const planNames = { free: "Free access", researcher: "Researcher access", cohort: "TRCA cohort access" };
type UsageWindow = Awaited<ReturnType<typeof readAccountUsage>>["day"];

function QuotaWindow({ period, usage }: { period: "daily" | "monthly"; usage: UsageWindow }) {
  const title = period === "daily" ? "Today" : "This month";
  const total = usage.reported + usage.reserved + usage.unconfirmed;
  const remaining = availableTokens(usage);
  const warning = remaining === 0 ? "Token limit reached." : total / usage.limit >= usageWarningRatio ? "Approaching the token limit." : null;
  const resetId = `${period}-usage-reset`;
  const warningId = `${period}-usage-warning`;
  return <article className="panel detail-panel form-stack usage-window">
    <div><h3>{title}</h3><p>{number.format(remaining)} of {number.format(usage.limit)} tokens available</p></div>
    <meter aria-label={`${title} model usage`} aria-describedby={warning ? warningId + " " + resetId : resetId}
      max={usage.limit} value={Math.min(usage.limit, total)} />
    {warning && <p id={warningId} className="notice warning">{warning}</p>}
    <dl><div><dt>Reported</dt><dd>{number.format(usage.reported)}</dd></div>
      <div><dt>Reserved for running tasks</dt><dd>{number.format(usage.reserved)}</dd></div>
      <div><dt>Awaiting usage confirmation</dt><dd>{number.format(usage.unconfirmed)}</dd></div></dl>
    <p id={resetId}>Resets <time dateTime={usage.resetsAt}>{date.format(new Date(usage.resetsAt))} UTC</time></p>
  </article>;
}

function RequestCount({ used, limit, model = false }: { used: number; limit: number; model?: boolean }) {
  const left = Math.max(0, limit - used);
  const label = model ? "Etta" : "Discovery";
  return <>
    <p>{number.format(left)} of {number.format(limit)} requests available today.</p>
    {used / limit >= usageWarningRatio && <p className="notice warning" role="status">
      {left === 0 ? label + " request limit reached. Resets at midnight UTC."
        : "Approaching the daily " + label + " request limit."}
    </p>}
  </>;
}

export default async function AccountSettings() {
  const session = await requireSession();
  const sandbox = testSettings(process.env);
  const [usage, pilot, hasBilling] = await Promise.all([
    readAccountUsage(session.id).catch(() => null),
    readPilotEnrollment(session.id).catch(() => null),
    hasBillingSubscription(session.id).catch(() => false),
  ]);
  const discoveryLimit = discoveryAttemptLimit();
  return <>
    <AppHeader email={session.email} />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading heading-actions">
        <div><h1>Plan and usage</h1><p>{session.email}</p></div>
        <div className="heading-actions">
          <Link className="button secondary" href="/app/settings/privacy">Data and privacy</Link>
          {(hasBilling || (sandbox?.canStart && sandbox.owner === session.id && !pilot)) && <Link className="button secondary" href="/app/settings/billing">Billing</Link>}
          {pilot && (pilotEnabled() || pilot.consentedAt) && <Link className="button secondary" href="/app/settings/pilot">TRCA pilot</Link>}
          <Link className="button secondary" href="/app">Your projects</Link>
        </div>
      </header>
      {usage ? <>
        <section className="panel detail-panel form-stack" aria-labelledby="plan-title">
          <div><h2 id="plan-title">{planNames[usage.plan]}</h2>
            {usage.expiresAt && <p>Current access ends <time dateTime={usage.expiresAt}>{date.format(new Date(usage.expiresAt))} UTC</time>.</p>}
          </div>
          <p>Paid checkout is unavailable.</p>
        </section>
        <section className="form-stack" aria-labelledby="model-title">
          <div><h2 id="model-title">Etta model usage</h2><p>Usage covers evidence search by meaning, claim checks, matrix suggestions, synthesis, and writing suggestions.</p></div>
          <article className="panel detail-panel form-stack">
            <div><h3>Shared Etta requests</h3>
              <RequestCount used={usage.evidenceAttempts} limit={dailyModelAttempts} model />
            </div>
            <p>Allow {modelPauseSeconds} seconds between requests. A started request counts even if it fails.
              Previews are free. The count resets at midnight UTC.</p>
          </article>
          <div className="usage-windows"><QuotaWindow period="daily" usage={usage.day} /><QuotaWindow period="monthly" usage={usage.month} /></div>
          <p className="profile-field-note">PenPal reserves an estimate before an Etta task starts. Confirmed usage replaces the estimate. Requests without confirmed usage retain their estimate for the current quota period.</p>
        </section>
        <section className="panel detail-panel form-stack" aria-labelledby="discovery-title">
          <div><h2 id="discovery-title">Discovery usage</h2><RequestCount used={usage.discoveryAttempts} limit={discoveryLimit} /></div>
          <p>Includes literature search, DOI lookups and checks, and journal matching. Resets at midnight UTC.</p>
        </section>
      </> : <p className="notice warning" role="status">Account usage is temporarily unavailable. Reload this page to check again.</p>}
    </main>
  </>;
}
