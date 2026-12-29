"use client";

import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import { projectPath } from "@/lib/workflow";
import { savePilotDecision } from "@/app/app/settings/pilot/actions";
import { Modal } from "@/components/primitives";
import { pilotCohorts, pilotConsentVersion, pilotFirstWeekEnd, practiceProject,
  type PilotEnrollment, type PilotProject } from "@/lib/pilot-consent";

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const showDate = (value: string) => date.format(new Date(value)) + " UTC";
const ratings = ["Not useful", "Slightly useful", "Moderately useful", "Useful", "Very useful"];

function PilotFeedback({ state }: { state: NonNullable<Awaited<ReturnType<typeof savePilotDecision>>> }) {
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (active === document.body || active === message.current?.closest("dialog") ||
        (active && message.current?.closest("form")?.contains(active))) {
      message.current?.focus();
    }
  }, [state]);
  return <div>
    <p ref={message} tabIndex={-1} role={state.kind === "error" ? "alert" : "status"}
      className={state.kind === "error" ? "notice warning" : undefined}>{state.message}</p>
    {state.kind === "error" && <button type="button" className="button secondary"
      onClick={() => window.location.replace("/app/settings/pilot")}>Check pilot status</button>}
  </div>;
}

function JoinPilot({ ownerId }: { ownerId: string }) {
  const [state, submit, pending] = useActionState(savePilotDecision, null);
  return <form className="form-stack" action={submit}>
    <input type="hidden" name="expectedOwnerId" value={ownerId} />
    <input type="hidden" name="action" value="join" />
    <input type="hidden" name="version" value={pilotConsentVersion} />
    <label className="check"><input type="checkbox" name="consent" required disabled={pending} />
      I agree to take part and allow PenPal to count my pilot activity.</label>
    {!pending && state && <PilotFeedback state={state} />}
    <div><button className="button" disabled={pending}>{pending ? "Joining…" : "Join pilot"}</button></div>
  </form>;
}

function PilotRating({ ownerId, rating }: { ownerId: string; rating: number | null }) {
  const [state, submit, pending] = useActionState(savePilotDecision, null);
  const [selected, setSelected] = useState(String(rating ?? ""));
  const [edited, setEdited] = useState(false);
  return <section className="panel detail-panel form-stack" aria-labelledby="pilot-rating-title">
    <div><h2 id="pilot-rating-title">Rate Etta’s help</h2><p>Sharing your rating is optional.</p></div>
    {rating !== null && <p>Saved rating · {rating} of 5 — {ratings[rating - 1]}</p>}
    {/* A server action can return an unconfirmed save. Keep the selected option through the form reset. */}
    <form className="form-stack" action={submit} onSubmit={() => setEdited(false)} onReset={event => event.preventDefault()}>
      <input type="hidden" name="expectedOwnerId" value={ownerId} />
      <input type="hidden" name="action" value="rate" />
      <div className="field">
        <label htmlFor="pilot-score">How useful was Etta for your research task?</label>
        <select id="pilot-score" name="rating" value={selected} required disabled={pending}
          onChange={event => { setSelected(event.target.value); setEdited(true); }}>
          <option value="">Choose a rating</option>
          {ratings.map((label, index) => <option key={label} value={index + 1}>{index + 1} — {label}</option>)}
        </select>
      </div>
      {!pending && !edited && state && <PilotFeedback state={state} />}
      <div><button className="button secondary" disabled={pending}>{pending ? "Saving…" : "Save rating"}</button></div>
    </form>
  </section>;
}

function WithdrawPilot({ ownerId }: { ownerId: string }) {
  const [open, setOpen] = useState(false);
  return <div>
    <button className="button secondary" type="button" onClick={() => setOpen(true)}>Withdraw from pilot</button>
    {open && <WithdrawalConfirmation ownerId={ownerId} close={() => setOpen(false)} />}
  </div>;
}

function WithdrawalConfirmation({ ownerId, close }: { ownerId: string; close: () => void }) {
  const [state, submit, pending] = useActionState(savePilotDecision, null);
  return <Modal title="Withdraw from the pilot?" onClose={close} dismissible={!pending}>
    <form className="form-stack" action={submit}>
      <input type="hidden" name="expectedOwnerId" value={ownerId} />
      <input type="hidden" name="action" value="withdraw" />
      <input type="hidden" name="confirm" value="yes" />
      <p>PenPal will remove your rating and exclude your activity from future pilot reports.
        Your projects will stay available. You can’t rejoin with this invitation.</p>
      {!pending && state && <PilotFeedback state={state} />}
      <div className="heading-actions">
        <button className="button secondary" type="button" disabled={pending} onClick={close}>Cancel</button>
        <button className="button" disabled={pending}>{pending ? "Withdrawing…" : "Withdraw"}</button>
      </div>
    </form>
  </Modal>;
}

export function PilotTaskGuide({ cohort, projects }: {
  cohort: PilotEnrollment["cohort"];
  projects: PilotProject[] | null;
}) {
  const [selection, setSelection] = useState(() => practiceProject(projects, null)?.id ?? "");
  const project = practiceProject(projects, selection);
  return <>
    {projects === null ? <p className="notice warning" role="status">Project shortcuts are unavailable. Open Your projects to continue.</p>
      : projects.length > 0 && <div className="field">
        <label htmlFor="pilot-project">Active projects created since you joined</label>
        <span className="select-wrap">
          <select id="pilot-project" value={project?.id ?? ""} onChange={event => setSelection(event.target.value)}>
            {(!project || projects.length > 1) && <option value="">Choose your practice project</option>}
            {projects.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
          <ChevronDown size={17} aria-hidden="true" />
        </span>
      </div>}
    {project && <div className="literature-source-actions">
      <Link className="button primary" href={projectPath(project.id, "literature")} prefetch={false}>Open Literature</Link>
      <Link className="button secondary" href={projectPath(project.id, "write")} prefetch={false}>Open draft</Link>
    </div>}
    {projects?.length === 0 && <p>Create a project for your assigned topic. Review the separate permission to share
      search terms with OpenAlex. On the project overview, choose <strong>Find sources with Etta</strong>.</p>}
    <div className="literature-source-actions">
      <Link className={projects?.length === 0 ? "button primary" : "button secondary"} href="/app/new">New project</Link>
      <Link className={projects === null ? "button primary" : "button secondary"} href="/app">Your projects</Link>
    </div>
    <div>
      <p><strong>Literature.</strong> Search for your topic with Etta. Save a paper with a DOI and check for “Metadata verified”.
        Read the source and attach an excerpt you have permission to store.</p>
      <p><strong>Write.</strong> Cite the paper in a sentence the excerpt supports. Wait for the draft to save,
        then reopen it and check that the citation links to the same DOI.</p>
    </div>
    {cohort === "trca-february" && project && <details className="project-details">
      <summary>February follow-up tasks</summary>
      <div className="form-stack">
        <p>Only try the tasks your facilitator assigns.</p>
        <p><Link href={projectPath(project.id, "write")} prefetch={false}>Writing</Link> · Revise a paragraph, reopen the draft and restore the earlier wording. Check the citation.</p>
        <p><Link href={projectPath(project.id, "data")} prefetch={false}>Analysis</Link> · Use the supplied synthetic data. Stop if the safety scan fails.
          Run the comparison, reopen the result and download the reproducibility package.</p>
        <p><Link href={projectPath(project.id, "review")} prefetch={false}>Review and export</Link> · Address a finding. Open the Word and PDF copies and compare their revisions and citations.</p>
        <p><Link href={projectPath(project.id, "review") + "&tab=journals"} prefetch={false}>Journal match</Link> · Explain why one journal might fit and what you still need to check.</p>
      </div>
    </details>}
    <div>
      <p><strong>Come back 1–14 days later.</strong> Before your cohort closes, add evidence or revise the paragraph.</p>
      <p>Need help? Ask your facilitator or <Link href="/app/settings/privacy#private-feedback-title" prefetch={false}>send feedback</Link>.
        Describe where you got stuck without sharing private research.</p>
    </div>
  </>;
}

export function PilotParticipation({ ownerId, enrollment, enabled, children }: {
  ownerId: string; enrollment: PilotEnrollment; enabled: boolean; children?: ReactNode;
}) {
  const { status, consentedAt, opensAt, closesAt } = enrollment;
  const taskHeading = useRef<HTMLHeadingElement>(null);
  const participationStatus = useRef<HTMLParagraphElement>(null);
  const previousStatus = useRef(status);
  useEffect(() => {
    if (previousStatus.current === "invited" && status === "participating") taskHeading.current?.focus();
    if (previousStatus.current !== "withdrawn" && status === "withdrawn") participationStatus.current?.focus();
    previousStatus.current = status;
  }, [status]);
  const statusLabel = {
    upcoming: `Your invitation opens ${showDate(opensAt)}.`,
    invited: enabled ? "You’ve been invited to join." : "Joining is temporarily paused.",
    participating: enabled ? "You’re taking part through " + showDate(closesAt) + "."
      : "Pilot tasks and ratings are paused. You can still withdraw.",
    closed: "This pilot cohort has ended.",
    withdrawn: "You’ve withdrawn from the pilot. Future reports will exclude your activity and rating.",
  }[status];
  return <>
    <section className="panel detail-panel form-stack" aria-labelledby="pilot-cohort-title">
      <div><h2 id="pilot-cohort-title">{pilotCohorts[enrollment.cohort]}</h2>
        <p ref={participationStatus} tabIndex={-1} role="status">{statusLabel}</p></div>
      {status === "withdrawn" && <div><Link href="/app" className="button secondary">Your projects</Link></div>}
      {consentedAt && status !== "withdrawn" && <p>You joined on {showDate(consentedAt)}.
        Withdrawing removes your rating from PenPal and excludes your activity from future pilot reports.</p>}
      {(status === "upcoming" || status === "invited") && <p>Participation is optional. PenPal uses saved activity dates
        from projects, searches, sources, evidence, and drafts. Pilot reports contain totals for activity, reported Etta token
        use, and optional ratings. Your projects stay private. You can withdraw at any time.</p>}
      {enabled && status === "invited" && <JoinPilot ownerId={ownerId} />}
      {consentedAt && status !== "withdrawn" && <WithdrawPilot ownerId={ownerId} />}
    </section>
    {enabled && status === "participating" && consentedAt && <section className="panel detail-panel form-stack" aria-labelledby="pilot-tasks">
      <div>
        <h2 id="pilot-tasks" tabIndex={-1} ref={taskHeading}>Find and cite a paper</h2>
        <p>First-week goal by {showDate(pilotFirstWeekEnd(consentedAt, closesAt))} · Create a practice project,
          run a search that returns results and save a paper. Keep the evidence and draft in that same project.</p>
        <p>Taking part in an observed session? Wait for the facilitator to start. Observation needs your separate consent.</p>
      </div>
      {children}
    </section>}
    {enabled && status === "participating" && (enrollment.canRate
      ? <PilotRating ownerId={ownerId} rating={enrollment.rating} />
      : <p>Complete a literature search with results to rate Etta’s help.</p>)}
  </>;
}
