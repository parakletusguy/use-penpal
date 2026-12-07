"use client";

import { useActionState, useState } from "react";
import { savePilotDecision } from "@/app/app/settings/pilot/actions";
import { Modal } from "@/components/primitives";
import { pilotCohorts, pilotConsentVersion, type PilotEnrollment } from "@/lib/pilot-consent";

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const showDate = (value: string) => date.format(new Date(value)) + " UTC";
const ratings = ["Not useful", "Slightly useful", "Moderately useful", "Useful", "Very useful"];

function JoinPilot() {
  const [state, submit, pending] = useActionState(savePilotDecision, null);
  return <form className="form-stack" action={submit}>
    <input type="hidden" name="action" value="join" />
    <input type="hidden" name="version" value={pilotConsentVersion} />
    <label className="check"><input type="checkbox" name="consent" required disabled={pending} />
      I agree to take part and allow PenPal to count my pilot activity.</label>
    {state?.kind === "error" && <p role="alert" className="notice warning">{state.message}</p>}
    <div><button className="button" disabled={pending}>{pending ? "Joining…" : "Join pilot"}</button></div>
  </form>;
}

function PilotRating({ rating }: { rating: number | null }) {
  const [state, submit, pending] = useActionState(savePilotDecision, null);
  return <section className="panel detail-panel form-stack" aria-labelledby="pilot-rating-title">
    <div><h2 id="pilot-rating-title">Rate Etta’s help</h2><p>Sharing your rating is optional.</p></div>
    <form className="form-stack" action={submit}>
      <input type="hidden" name="action" value="rate" />
      <div className="field">
        <label htmlFor="pilot-score">How useful was Etta for your research task?</label>
        <select id="pilot-score" name="rating" defaultValue={rating ?? ""} required disabled={pending}>
          <option value="">Choose a rating</option>
          {ratings.map((label, index) => <option key={label} value={index + 1}>{index + 1} — {label}</option>)}
        </select>
      </div>
      {state && <p role={state.kind === "error" ? "alert" : "status"} className={state.kind === "error" ? "notice warning" : undefined}>{state.message}</p>}
      <div><button className="button secondary" disabled={pending}>{pending ? "Saving…" : "Save rating"}</button></div>
    </form>
  </section>;
}

function WithdrawPilot() {
  const [open, setOpen] = useState(false);
  const [state, submit, pending] = useActionState(savePilotDecision, null);
  return <div>
    <button className="button secondary" type="button" onClick={() => setOpen(true)}>Withdraw from pilot</button>
    {open && <Modal title="Withdraw from the pilot?" onClose={() => setOpen(false)} dismissible={!pending}>
      <form className="form-stack" action={submit}>
        <input type="hidden" name="action" value="withdraw" />
        <input type="hidden" name="confirm" value="yes" />
        <p>PenPal will exclude your activity and rating from future pilot reports. You can continue using your saved projects.</p>
        {state?.kind === "error" && <p role="alert" className="notice warning">{state.message}</p>}
        <div className="heading-actions">
          <button className="button secondary" type="button" disabled={pending} onClick={() => setOpen(false)}>Keep participating</button>
          <button className="button" disabled={pending}>{pending ? "Withdrawing…" : "Withdraw"}</button>
        </div>
      </form>
    </Modal>}
  </div>;
}

export function PilotParticipation({ enrollment, enabled }: { enrollment: PilotEnrollment; enabled: boolean }) {
  const { status, consentedAt, opensAt, closesAt } = enrollment;
  const statusLabel = {
    upcoming: `Your invitation opens ${showDate(opensAt)}.`,
    invited: enabled ? "You’ve been invited to join." : "Joining is temporarily paused.",
    participating: `You’re taking part through ${showDate(closesAt)}.`,
    closed: "This pilot cohort has ended.",
    withdrawn: "You’ve withdrawn from the pilot.",
  }[status];
  return <>
    <section className="panel detail-panel form-stack" aria-labelledby="pilot-cohort-title">
      <div><h2 id="pilot-cohort-title">{pilotCohorts[enrollment.cohort]}</h2><p role="status">{statusLabel}</p></div>
      {(status === "upcoming" || status === "invited") && <p>Participation is optional. PenPal uses saved activity dates
        from projects, searches, sources, evidence, and drafts. Pilot reports contain totals for activity, reported Etta token
        use, and optional ratings. Your projects stay private. You can withdraw at any time.</p>}
      {enabled && status === "invited" && <JoinPilot />}
      {consentedAt && status !== "withdrawn" && <WithdrawPilot />}
    </section>
    {enabled && status === "participating" && (enrollment.canRate
      ? <PilotRating rating={enrollment.rating} />
      : <p>Complete a literature search with results to rate Etta’s help.</p>)}
  </>;
}
