"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { EttaAvatar, Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import { confirmedReviewDecision, reviewCategories, reviewClaimLabel, reviewDecisionLabel, reviewRecheckPath, reviewSeverity, reviewWritingPath, type ReviewDecision, type ReviewFinding,
  type ReviewLocation, type ReviewReport, type ReviewState } from "@/lib/review-model";
import { reviewQueue } from "@/lib/review-queue";
import { downloadSheet } from "@/lib/spreadsheet-csv";
import { passagePath, projectPath, sourcePath } from "@/lib/workflow";

const states = { open: "Open", acknowledged: "Acknowledged", resolved: "Resolved" } as const;
const message = (error: unknown) => error instanceof Error ? error.message : "The manuscript review could not be opened.";

function FindingLocation({ projectId, version, location, earlier = false }: {
  projectId: string; version: number; location: ReviewLocation; earlier?: boolean;
}) {
  const section = location.section?.title ?? "Manuscript";
  const context = location.paragraph === null ? section : `${section} · Paragraph ${location.paragraph}`;
  return <div className="form-stack review-location">
    <p>{earlier ? "Matching or earlier location · " : ""}{context}</p>
    {location.excerpt && <blockquote className="preparation-text">{location.excerpt.replace(/\ufffc/g, "[citation]")}</blockquote>}
    <Link className="inline-link" href={reviewWritingPath(projectId, location, version)}>
      {location.paragraph === null ? "Open " + section : "Open paragraph " + location.paragraph + " in Write"}
    </Link>
  </div>;
}

function DecisionDialog({ projectId, reportVersion, finding, ordinal, prior, onClose, onSave }: {
  projectId: string; reportVersion: number; finding: ReviewFinding; ordinal: number; prior?: ReviewDecision;
  onClose: () => void; onSave: (saved: ReviewDecision) => void;
}) {
  const prefix = useId();
  const [state, setState] = useState<ReviewState>(prior?.state ?? "acknowledged");
  const [note, setNote] = useState(prior?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true);
    setError("");
    const deadline = AbortSignal.timeout(15_000);
    const input = { draftVersion: reportVersion, findingKey: finding.key, version: prior?.version ?? 0, state, note };
    try {
      const receipt = await requestJson<unknown>(`/api/projects/${projectId}/review`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, signal: deadline, redirect: "error",
        body: JSON.stringify(input),
      });
      deadline.throwIfAborted();
      const decision = confirmedReviewDecision(receipt, input);
      if (!decision) throw new Error("PenPal could not confirm this decision. Your note is still here. Try saving again.");
      onSave(decision);
    } catch (fault) {
      setError(deadline.aborted || fault instanceof TypeError
        ? "PenPal could not confirm the save. Check your connection and try again with the same note." : message(fault));
    }
    finally { setBusy(false); }
  }
  return <Modal title={<>{prior ? "Change review decision" : "Record review decision"}
    <span className="sr-only"> {reviewDecisionLabel(finding, ordinal)}</span></>} onClose={onClose} dismissible={!busy}>
    <p>{finding.title}</p>
    <p className="profile-field-note">Revision {reportVersion + 1} · Finding {ordinal}
      {finding.location?.paragraph && " · Paragraph " + finding.location.paragraph}</p>
    {finding.claim && <p>{reviewClaimLabel(finding.claim)}</p>}
    {finding.reassessment ? <p className="notice warning">A review decision cannot replace missing evidence.
      Recheck the claim in Write or revise the manuscript, then refresh the review.</p>
      : finding.severity === "critical" && <p className="notice warning">Correct this issue in the manuscript or source record and refresh the review. Acknowledging it keeps it in the critical queue.</p>}
    <form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
      <div className="field">
        <label htmlFor={prefix + "-state"}>Review status</label>
        <select id={prefix + "-state"} value={state} disabled={busy} onChange={(event) => {
          const value = (Object.keys(states) as ReviewState[]).find((item) => item === event.target.value);
          if (value) setState(value);
        }}>
          <option value="open">Open</option><option value="acknowledged">Acknowledged</option>
          {finding.severity !== "critical" && !finding.reassessment && <option value="resolved">Resolved</option>}
        </select>
      </div>
      <div className="field">
        <label htmlFor={prefix + "-note"}>Review note (optional)</label>
        <textarea id={prefix + "-note"} value={note} maxLength={500} rows={3} disabled={busy} onChange={(event) => setNote(event.target.value)} />
      </div>
      <p className={error ? "notice warning" : "sr-only"} role="alert" aria-atomic="true">{error}</p>
      <p className="sr-only" role="status" aria-atomic="true">{busy && "Saving review decision…"}</p>
      <div><button className="button primary" type="submit" aria-disabled={busy || undefined}>{busy ? "Saving…" : "Save decision"}</button></div>
    </form>
  </Modal>;
}

const filters = { all: "All severities", blocking: "Blocks verified export", critical: "Critical", major: "Major", suggestion: "Suggestions" } as const;

export function ManuscriptReview({ projectId, projectTitle }: { projectId: string; projectTitle: string }) {
  const path = `/api/projects/${projectId}/review`;
  const filterId = useId();
  const arrival = useRef<string | null>(null);
  const awaitingEntry = useRef(true);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const [report, setReport] = useState<ReviewReport>();
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  const [decisionFilter, setDecisionFilter] = useState("");
  const [category, setCategory] = useState("");
  const [section, setSection] = useState("");
  function showFindings(value: keyof typeof filters) {
    setFilter(value); setDecisionFilter(""); setCategory(""); setSection("");
  }
  const [selected, select] = useState<ReviewFinding>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const savedDecision = useRef<{ index: number; message: string } | null>(null);

  useEffect(() => {
    const saved = savedDecision.current;
    if (selected || !saved) return;
    // The page outside the modal is inert until it closes. Restore focus
    // before changing the live status so its announcement survives dismissal.
    const frame = requestAnimationFrame(() => {
      savedDecision.current = null;
      if (document.activeElement === document.body) {
        const next = document.getElementById(filterId + "-finding-" + saved.index);
        (next ?? document.getElementById(filterId))?.focus();
      }
      setNotice(saved.message);
    });
    return () => cancelAnimationFrame(frame);
  }, [selected, filterId]);

  useEffect(() => {
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(18_000);
    void requestJson<{ report: ReviewReport; exportTargets?: Record<string, number> }>(path,
      { signal: AbortSignal.any([controller.signal, deadline]) })
      .then(({ report, exportTargets }) => {
        if (controller.signal.aborted) return;
        deadline.throwIfAborted();
        setReport(report);
        if (!awaitingEntry.current) return;
        awaitingEntry.current = false;
        const fragment = window.location.hash.slice(1);
        if (!fragment.startsWith("export-finding-")) return;
        const index = exportTargets?.[fragment];
        if (index !== undefined && report.findings[index]) {
          arrival.current = filterId + "-finding-" + index;
        } else {
          setNotice("That export finding changed or no longer blocks this revision. Check the current review below.");
          arrival.current = filterId + "-notice";
        }
      })
      .catch((fault: unknown) => {
        if (!controller.signal.aborted) setError(deadline.aborted
          ? "The review took too long. Use Refresh review to try again." : message(fault));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path, refresh, filterId]);

  useEffect(() => {
    if (loading || !arrival.current) return;
    const target = document.getElementById(arrival.current);
    arrival.current = null;
    // Don't pull the researcher away if they tabbed elsewhere while the review loaded.
    const retrying = refresh > 0 && document.activeElement === refreshButton.current;
    if (!target || (!retrying && document.activeElement instanceof HTMLElement && document.activeElement.tabIndex >= 0)) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  }, [loading, refresh]);

  const { decisions, findings, sections, categories, visible, blocking, hidden, critical, summary, pendingCount, correctionList } =
    reviewQueue(report, { filter, decisionFilter, category, section });

  return <section className="form-stack manuscript-review">
    <header className="page-heading heading-actions">
      <div><h1>Manuscript review</h1>{report && <p>Saved draft revision {report.version + 1} · Research profile revision {report.profileVersion}</p>}</div>
      <div className="project-action-buttons">
        <Link className="button secondary" href={projectPath(projectId, "write")}>Open manuscript</Link>
        <button ref={refreshButton} className="button secondary" type="button" aria-disabled={loading || undefined} onClick={() => {
          if (loading) return;
          showFindings("all"); setReport(undefined); setLoading(true); setError(""); setNotice(""); setRefresh((value) => value + 1);
        }}>Refresh review</button>
      </div>
    </header>
    <p id={filterId + "-notice"} tabIndex={-1} className={notice ? "notice" : "sr-only"} role="status" aria-atomic="true">{notice}</p>
    <section className="panel detail-panel form-stack" aria-label="Review summary">
      <h2 className="review-summary-heading"><EttaAvatar />Review summary</h2>
      <p className={error ? "notice warning" : "sr-only"} role="alert" aria-atomic="true">{error}</p>
      <p className={error ? "sr-only" : undefined} role="status" aria-atomic="true">
        {loading ? "Checking the saved manuscript…" : summary}
      </p>
      {report && <>
        <p>Checks cover saved text, linked analysis results, claim assessments, citations and earlier passages. Check unlinked numbers separately.</p>
        <p className="profile-field-note">Internal overlap compares text within this manuscript. External similarity screening requires a separate service.</p>
        {report.limited && <p className="notice warning">Some checks were incomplete. Check for unavailable results, more than 24 distinct linked runs, other review limits or unsupported text. Refresh the review before confirming readiness.</p>}
      </>}
    </section>
    {report && <>
      {report.findings.length > 0 && <section aria-label="Filter manuscript findings" className="panel detail-panel form-stack">
          <div className="heading-actions">
            <h2>Issue queue</h2>
            <button type="button" className="text-button inline-link" onClick={() => showFindings("all")}>Clear filters</button>
          </div>
          <div className="workspace-filters">
            <label className="field">Severity
              <select id={filterId} value={filter} onChange={e => setFilter(e.target.value as keyof typeof filters)}>
                {Object.entries(filters).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
              </select>
            </label>
            <label className="field">Decision
              <select value={decisionFilter} onChange={e => setDecisionFilter(e.target.value)}>
                <option value="">All decisions</option>
                {Object.entries(states).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
              </select>
            </label>
            <label className="field">Category
              <select value={category} onChange={e => setCategory(e.target.value)}>
                <option value="">All categories</option>
                {Array.from(categories).map(key => <option key={key} value={key}>{reviewCategories[key]}</option>)}
              </select>
            </label>
            <label className="field">Section
              <select value={section} onChange={e => setSection(e.target.value)}>
                <option value="">All sections</option>
                {Array.from(sections).map(([id, title]) => <option value={id} key={id}>{title}</option>)}
              </select>
            </label>
          </div>
          <div className="heading-actions">
            <p role="status">{visible.length} of {findings.length} findings{hidden > 0 && " · " + hidden + " blocking verified export hidden by filters"}</p>
            {blocking > 0 && <button className="button secondary" type="button" onClick={() => showFindings("blocking")}>
              Show blocking issues ({blocking})</button>}
          </div>
          {pendingCount > 0 && <div className="form-stack">
            <div><button type="button" className="button secondary" disabled={loading || Boolean(error)}
              style={{ maxWidth: "100%", whiteSpace: "normal" }} aria-describedby={filterId + "-corrections"} onClick={() => {
                try {
                  downloadSheet("penpal-corrections-revision-" + (report.version + 1) + ".csv", correctionList(projectTitle));
                  setNotice("Correction list prepared for revision " + (report.version + 1) + ".");
                } catch { setNotice("The download couldn’t start. Check browser downloads and try again."); }
              }}>Download correction list (.csv)</button></div>
            <p id={filterId + "-corrections"} className="profile-field-note">
              Includes {pendingCount} unresolved {pendingCount === 1 ? "finding" : "findings"} in this view, with locations and suggested fixes.
              Excerpts and review notes stay in PenPal.
            </p>
          </div>}
          {critical > 0 && <p className="profile-field-note">Acknowledged critical issues still block verified export. You can download a draft at any time.</p>}
        </section>}
      {report.findings.length > 0 && visible.length === 0 && <p>No findings match this filter.</p>}
      {visible.map((finding, index) => {
        const decision = decisions.get(finding.key);
        const { claim, source } = finding;
        const actionLabel = decision ? "Change review decision" : "Record review decision";
        const recheck = reviewRecheckPath(projectId, finding, report.version);
        return <article className="panel detail-panel form-stack" key={finding.key}>
          <div className="project-action-buttons">
            <span className={"badge " + (finding.severity === "critical" ? "warning" : "neutral")}>{reviewSeverity[finding.severity]}</span>
            <span>{reviewCategories[finding.category]}</span>
            {decision && decision.state !== "open" && <span className="badge neutral">{states[decision.state]}</span>}
          </div>
          <h2 id={filterId + "-finding-" + index} tabIndex={-1}>{finding.title}</h2><p>{finding.rationale}</p><p><strong>Suggested fix</strong> · {finding.fix}</p>
          {finding.reassessment && <p className="notice warning">
            {recheck ? <Link className="inline-link" prefetch={false} href={recheck}>
              Open required check in Write<span className="sr-only"> for paragraph {finding.location?.paragraph}, finding {index + 1} · {source?.title}</span>
            </Link> : <>In Write, open <strong>Saved claim checks</strong></>}
            {" "}to review a saved assessment or choose <strong>Recheck this wording</strong> for new evidence. Refresh the review when done.</p>}
          {finding.location && <FindingLocation projectId={projectId} version={report.version} location={finding.location} />}
          {finding.earlier && <FindingLocation projectId={projectId} version={report.version} location={finding.earlier} earlier />}
          {finding.reportedResult && <Link className="inline-link" prefetch={false}
            href={projectPath(projectId, "review") + "&tab=results&resultPage=" + finding.reportedResult.page + "#reported-result-" + finding.reportedResult.ordinal}>
            Compare reported result {finding.reportedResult.ordinal}
          </Link>}
          {claim && <p>{reviewClaimLabel(claim)}</p>}
          {claim?.text_id && claim.passage_no ? <Link className="inline-link" href={passagePath(projectId, {
            source_id: claim.source_id, text_id: claim.text_id, passage_no: claim.passage_no,
          })}>Open passage {claim.passage_no} for claim check {claim.ordinal}{source && " · " + source.title}</Link>
            : source && <Link className="inline-link" href={sourcePath(projectId, source.id)}>
              {finding.reassessment ? "Open source to attach evidence" : "Open source"}{claim && " for claim check " + claim.ordinal} · {source.title}
            </Link>}
          {decision?.note && <p className="preparation-text">{decision.note}</p>}
          <div className="project-action-buttons"><button className="button secondary" type="button"
            aria-label={actionLabel + " " + reviewDecisionLabel(finding, index + 1)} onClick={() => {
              savedDecision.current = null;
              setNotice(""); select(finding);
          }} disabled={loading || Boolean(error)}>
            {actionLabel}</button>
            {index + 1 < visible.length && <button type="button" className="text-button inline-link"
              onClick={() => document.getElementById(filterId + "-finding-" + (index + 1))?.focus()}>Next finding</button>}
          </div>
        </article>;
      })}
    </>}
    {selected && report && <DecisionDialog projectId={projectId} reportVersion={report.version} finding={selected} ordinal={visible.indexOf(selected) + 1}
      prior={decisions.get(selected.key)} onClose={() => select(undefined)} onSave={(decision) => {
        setReport((previous) => previous && { ...previous, decisions: [...previous.decisions.filter(({ finding_key }) => finding_key !== decision.finding_key), decision] });
        savedDecision.current = {
          index: visible.findIndex(item => item.key === selected.key),
          message: "Review decision saved. " + states[decision.state] + " · Revision " + (report.version + 1) + ".",
        };
        select(undefined);
      }} />}
  </section>;
}
