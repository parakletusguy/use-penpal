import Link from "next/link";
import { AppHeader } from "@/components/shell";
import { formatBillingAmount, formatBillingDate, readAccountBilling } from "@/lib/billing";
import { requireSession } from "@/lib/supabase";

export const metadata = { title: "Billing" };

export default async function BillingSettings() {
  const session = await requireSession();
  const billing = await readAccountBilling(session.id).catch(() => undefined);
  return <>
    <AppHeader email={session.email} />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading heading-actions">
        <div><h1>Billing</h1><p>Check your subscription and download payment records.</p></div>
        <Link className="button secondary" href="/app/settings">Plan and usage</Link>
      </header>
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
                <div><strong>{formatBillingAmount(item.amountMinor,item.currency)}</strong>
                  <p><time dateTime={item.paidAt}>{formatBillingDate(item.paidAt)}</time></p>
                  {item.refundedMinor > 0 && <p>Refunded {formatBillingAmount(item.refundedMinor,item.currency)}</p>}
                </div>
                <a className="button secondary" href={`/api/account/billing/receipts/${item.id}`}
                  aria-label={`Download payment record for ${formatBillingAmount(item.amountMinor,item.currency)} on ${formatBillingDate(item.paidAt)}, ending in ${item.id.slice(-8)}`}>
                  Download payment record
                </a>
              </div>
            </li>)}
          </ul>
        </section>}
      </> : <p className="notice" role="status">{billing === undefined ? "Billing history is temporarily unavailable." : "You have no billing history."}</p>}
    </main>
  </>;
}
