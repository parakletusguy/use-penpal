import Link from "next/link";
import { AppHeader } from "@/components/shell";
import { availableTokens, dailyModelAttempts, modelPauseSeconds, usageWarningRatio } from "@/lib/etta-allowance";
import { enabledModelTask, readAccountUsage } from "@/lib/account-usage";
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

const modelTools = [
  ["evidence-search", "Search by meaning"],
  ["claim-check", "Claim checks"],
  ["matrix-extraction", "Matrix suggestions"],
  ["synthesis", "Synthesis"],
  ["writing-suggestion", "Writing suggestions"],
] as const;

async function EttaAvailability() {
  const tools = await Promise.all(modelTools.map(async ([task, label]) => ({ label, configured: await enabledModelTask(task) })));
  return <article className="panel detail-panel form-stack usage-window" aria-labelledby="etta-availability">
    <div><h3 id="etta-availability">Etta availability</h3>
      <p>Configured tools still depend on service availability and your remaining allowance.</p>
    </div>
    <dl>{tools.map(({ label, configured }) => <div key={label}>
      <dt>{label}</dt><dd>{configured ? "Configured" : "Unavailable"}</dd>
    </div>)}</dl>
    {tools.some(tool => !tool.configured) && <p>Compare evidence yourself in Check claim. You can also search by keyword, fill in the matrix and edit your draft.</p>}
  </article>;
}

function QuotaWindow({ period, usage }: { period: "daily" | "monthly"; usage: UsageWindow }) {
  const title = period === "daily" ? "Today" : "This month";
  const total = usage.reported + usage.reserved + usage.unconfirmed;
  const remaining = availableTokens(usage);
  const warning = remaining === 0 ? "Token limit reached." : total / usage.limit >= usageWarningRatio ? "Approaching the token limit." : null;
  const resetId = `${period}-usage-reset`;
  const warningId = `${period}-usage-warning`;
  return <article className="panel detail-panel form-stack usage-window">
    <div><h3>{title}</h3><p>{number.format(remaining)} of {number.format(usage.limit)} tokens remaining</p></div>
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
    <p>{number.format(left)} of {number.format(limit)} requests remaining today.</p>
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
    readPilotEnrollment(session.id).catch(() => undefined),
    hasBillingSubscription(session.id).catch(() => false),
  ]);
  const showTestBilling = sandbox?.canStart && sandbox.owner === session.id && pilot === null;
  const discoveryLimit = discoveryAttemptLimit();
  return <>
    <AppHeader email={session.email} />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading heading-actions">
        <div><h1>Plan and usage</h1><p>{session.email}</p></div>
        <div className="heading-actions">
          <Link className="button secondary" href="/app/settings/privacy">Data and privacy</Link>
          {(hasBilling || showTestBilling) && <Link className="button secondary" href="/app/settings/billing">Billing</Link>}
          {pilot && (pilotEnabled() || pilot.consentedAt) && <Link className="button secondary" href="/app/settings/pilot">TRCA pilot</Link>}
          <Link className="button secondary" href="/app">Your projects</Link>
        </div>
      </header>
      {pilot === undefined && <p className="notice warning" role="status">Pilot status is temporarily unavailable. Reload to check again.</p>}
      {usage ? <section className="panel detail-panel form-stack" aria-labelledby="plan-title">
        <div><h2 id="plan-title">{planNames[usage.plan]}</h2>
          {usage.expiresAt && <p>Current plan ends <time dateTime={usage.expiresAt}>{date.format(new Date(usage.expiresAt))} UTC</time>.</p>}
        </div>
        <p>Live payments are disabled.{showTestBilling && " Check Billing for test checkout eligibility."}</p>
      </section> : <p className="notice warning" role="status">Plan and usage details are temporarily unavailable. Reload to check again.</p>}
      <section className="form-stack" aria-labelledby="model-title">
        <h2 id="model-title">Etta model usage</h2>
        <EttaAvailability />
        {usage && <>
          <article className="panel detail-panel form-stack">
            <div><h3>Shared Etta requests</h3>
              <RequestCount used={usage.evidenceAttempts} limit={dailyModelAttempts} model />
            </div>
            <p>Allow {modelPauseSeconds} seconds between requests. A started request counts even if it fails.
              Previews are free. The count resets at midnight UTC.</p>
          </article>
          <div className="usage-windows"><QuotaWindow period="daily" usage={usage.day} /><QuotaWindow period="monthly" usage={usage.month} /></div>
          <p className="profile-field-note">PenPal reserves an estimate before an Etta task starts. Confirmed usage replaces the estimate. Requests without confirmed usage retain their estimate for the current quota period.</p>
        </>}
      </section>
      {usage && <section className="panel detail-panel form-stack" aria-labelledby="discovery-title">
        <div><h2 id="discovery-title">Discovery usage</h2><RequestCount used={usage.discoveryAttempts} limit={discoveryLimit} /></div>
        <p>Includes literature search, DOI lookups and checks, and journal matching. Resets at midnight UTC.</p>
      </section>}
    </main>
  </>;
}
