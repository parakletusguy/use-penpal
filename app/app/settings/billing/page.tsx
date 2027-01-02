import Link from "next/link";
import { AppHeader } from "@/components/shell";
import { formatBillingAmount, formatBillingDate, readAccountBilling } from "@/lib/billing";
import { requireSession } from "@/lib/supabase";
import { providerDatabaseReady } from "@/lib/provider-readiness";
import { checkoutOffer, latestPaidTrial, pendingCheckout } from "@/lib/paystack-trials";
import { approvedCheckout, testSettings } from "@/lib/paystack";
import { readPilotEnrollment } from "@/lib/pilot";

export const metadata = { title: "Billing" };

export default async function BillingSettings({ searchParams }: {
  searchParams: Promise<{ renewal?: string }>;
}) {
  const session = await requireSession();
  const billing = await readAccountBilling(session.id).catch(() => undefined);
  const sandbox = testSettings(process.env);
  const tester = sandbox?.owner === session.id;
  const eligible = tester && sandbox.canStart && (await readPilotEnrollment(session.id).catch(() => undefined)) === null;
  const trial = tester && sandbox
    ? await latestPaidTrial(sandbox, session.id).catch(() => undefined) : null;
  const sameAttempt = trial && trial.reference === "pp-" + sandbox?.checkoutId?.replaceAll("-", "");
  // A pause stops new offers. Existing bindings still need confirmation and support.
  const pending = tester && sandbox && trial !== undefined
    ? await pendingCheckout(sandbox, session.id, trial?.id).catch(() => undefined) : false;
  const candidate = eligible && pending === false && billing !== undefined && trial !== undefined && !sameAttempt;
  const offer = candidate && approvedCheckout(sandbox, trial);
  const checkoutReady = offer && !billing?.accessUntil && await providerDatabaseReady("checkout");
  const checkRenewal = (await searchParams).renewal === "check";
  return <>
    <AppHeader email={session.email} />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading heading-actions">
        <div><h1>Billing</h1><p>Check your subscription and download payment records.</p></div>
        <Link className="button secondary" href="/app/settings">Plan and usage</Link>
      </header>
      {tester && sandbox && (eligible || trial !== null || pending !== false) && <section className="panel detail-panel form-stack" aria-labelledby="test-checkout">
        <h2 id="test-checkout">Paystack test mode</h2>
        <p>Use test cards only. No real money moves. Pilot participation remains free.</p>
        {checkRenewal && <p role="status" className="notice">Refresh Billing to check the latest confirmation from Paystack.
          Any prepaid access continues through the end of its period.</p>}
        {(trial === undefined || pending === undefined) && <p role="status">Test subscription details are temporarily unavailable.</p>}
        {trial && <>
          <p>Last subscribed rate · {formatBillingAmount(trial.amount, "NGN")} per month.</p>
          {!billing?.cancellationAt && <details className="export-details">
            <summary>Stop automatic renewal</summary>
            <form method="post" action="/api/account/billing/renewal" className="form-stack">
              <input type="hidden" name="trial" value={trial.id} />
              <label className="check"><input type="checkbox" required name="confirm" value="stop" />
                Stop future test payments and keep any remaining access for this period.</label>
              <button className="button secondary" type="submit">Stop test renewal</button>
            </form>
          </details>}
        </>}
        {pending && <div className="notice form-stack">
          <p role="status">A test checkout is awaiting confirmation. PenPal has paused new checkouts to prevent duplicates.</p>
          {eligible ? <p>If you already submitted the payment, check its status here. If you haven’t submitted it and the original
            Paystack page is still open, you can continue there.</p>
            : <p>Test checkout is paused. Leave the checkout page and check the status here. Do not submit another payment.</p>}
          <form method="get" action="/app/settings/billing">
            <button className="button secondary" type="submit">Refresh billing status</button>
          </form>
          <p>If you closed checkout or the status stays pending, <Link href="/app/settings/privacy#private-feedback-title" prefetch={false}>report a pending test checkout</Link>. Include the approximate time and time zone. Leave out card details, codes and checkout links.</p>
        </div>}
        {candidate && !offer && <p role="status">{trial ? "Test plan changes are paused." : "This test rate is unavailable."}</p>}
        {offer && <>
          <p>{trial ? "Next available test plan" : "Monthly test plan"} · {formatBillingAmount(sandbox.amount, "NGN")} per month for Researcher access.</p>
          {billing?.accessUntil ? <p>Switch after renewal has stopped and the current period has ended.</p> :
            !checkoutReady ? <p role="status">Test checkout is paused until the billing records are ready.</p> :
            <form method="post" action="/api/account/billing/checkout">
              <p id="test-payment-data">PenPal sends Paystack a generated test email, checkout reference, plan, amount,
                currency and a link back to Billing. This request excludes your sign-in email and research.</p>
              <input type="hidden" name="offer" value={checkoutOffer(sandbox, trial?.id)} />
              <button className="button primary" type="submit" aria-describedby="test-payment-data">{trial ? "Check eligibility and switch test plan" : "Open test checkout"}</button>
            </form>}
        </>}
        {checkoutReady && <p>Return here after checkout. Refresh to see the latest payment confirmation.</p>}
      </section>}
      {billing ? <>
        <section className="panel detail-panel form-stack" aria-labelledby="billing-access">
          <div><h2 id="billing-access">Subscription access</h2>
            {billing.accessUntil ? <p>Researcher access through <time dateTime={billing.accessUntil}>{formatBillingDate(billing.accessUntil)}</time>.</p>
              : <p>{billing.payments.length > 0 || billing.cancellationAt ? "There is no active paid period."
                : billing.renewalFailed ? "Payment failed." : "Awaiting payment confirmation."}</p>}
          </div>
          {billing.renewalFailed && (billing.accessUntil || billing.payments.length > 0) &&
            <p className="notice warning">The latest subscription payment failed.</p>}
          {billing.cancellationAt && <p>Cancellation effective <time dateTime={billing.cancellationAt}>{formatBillingDate(billing.cancellationAt)}</time>.</p>}
        </section>
        {billing.payments.length > 0 && <section className="panel detail-panel form-stack" aria-labelledby="billing-history">
          <h2 id="billing-history">Payment history</h2>
          <ul className="form-stack">
            {billing.payments.map((item) => <li key={item.id}>
              <div className="heading-actions">
                <div><strong>{item.isTest && "Test payment · "}{formatBillingAmount(item.amountMinor,item.currency)}</strong>
                  {item.isTest && <p>Simulated payment. No money moved.</p>}
                  <p><time dateTime={item.paidAt}>{formatBillingDate(item.paidAt)}</time></p>
                  {item.refundedMinor > 0 && <p>Refunded {formatBillingAmount(item.refundedMinor,item.currency)}</p>}
                </div>
                <a className="button secondary" href={`/api/account/billing/receipts/${item.id}`}
                  aria-label={`Download ${item.isTest ? "test " : ""}payment record for ${formatBillingAmount(item.amountMinor,item.currency)} on ${formatBillingDate(item.paidAt)}, ending in ${item.id.slice(-8)}`}>
                  {item.isTest ? "Download test payment record" : "Download payment record"}
                </a>
              </div>
            </li>)}
          </ul>
        </section>}
      </> : <p className="notice" role="status">{billing === undefined ? "Billing history is temporarily unavailable." : pending ? "No confirmed payments yet." : "You have no billing history."}</p>}
    </main>
  </>;
}
