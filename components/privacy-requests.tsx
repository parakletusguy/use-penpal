"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AccountDataExport } from "@/components/account-data-export";
import { Modal } from "@/components/primitives";
import type { DeletionReceipt } from "@/lib/privacy-requests";
import { folderLabels, projectFolders } from "@/lib/project-management";
import { mergeReceipts, privacyScope, readReceipts, requestDeletion, sameProject, submitAction } from "@/lib/privacy-client";

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

type Project = { id: string; title: string; lifecycle: string; created_at: string };

function projectIdentity(project: Project, picker = false) {
  const folder = projectFolders.find(item => item === project.lifecycle);
  return (folder ? folderLabels[folder] : "Unknown folder") + (picker ? " · ID …" : " · ID ending in ") + project.id.slice(-8);
}

export function ProjectPrivacy({ projects, initialReceipts }: {
  projects: Project[] | null;
  initialReceipts: DeletionReceipt[] | null;
}) {
  const [snapshot, setSnapshot] = useState(initialReceipts);
  const [receipts, setReceipts] = useState(initialReceipts);
  // Server refreshes can arrive after a local submission or an active poll.
  if (snapshot !== initialReceipts) {
    setSnapshot(initialReceipts);
    setReceipts(previous => mergeReceipts(previous, initialReceipts));
  }
  const [selected, setSelected] = useState<Project | null>(null);
  const [submitted, setSubmitted] = useState<Project[]>([]);
  const [confirmation, setConfirmation] = useState<{ project: Project; operationId: string } | null>(null);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const pickerId = useId();
  const pending = receipts?.some((receipt) => !receipt.completed_at && !receipt.last_failed_at);

  useEffect(() => {
    if (!pending || busy) return;
    const controller = new AbortController();
    let remaining = 12;
    let timer: number;
    async function poll() {
      const next = await readReceipts(controller.signal).catch(() => null);
      if (controller.signal.aborted) return;
      if (next) setReceipts(previous => mergeReceipts(previous, next));
      if (--remaining > 0) timer = window.setTimeout(poll, 2500);
    }
    timer = window.setTimeout(poll, 2500);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [pending, busy]);

  const scope = privacyScope(projects, receipts, submitted);
  const available = scope.available ?? [];
  const current = selected && available.find(project => sameProject(project, selected));
  const attempted = confirmation && submitted.some(project => sameProject(project, confirmation.project));
  const canConfirm = confirmation && current && sameProject(confirmation.project, current);

  async function queue() {
    if (busy || attempted || !canConfirm || !confirmation || phrase !== "DELETE") return;
    setSubmitted(previous => [...previous, confirmation.project]);
    setBusy(true);
    setError("");
    try {
      const next = await requestDeletion(confirmation.project, confirmation.operationId);
      setConfirmation(null);
      setSelected(null);
      setNotice("Deletion request saved.");
      setReceipts(previous => mergeReceipts(previous, next));
    } catch (error) {
      setError(error instanceof Error ? error.message : "The deletion request could not be saved.");
    } finally { setBusy(false); }
  }

  async function review(requestId?: string) {
    setBusy(true);
    setError("");
    try {
      if (requestId) await submitAction({ action: "retry-deletion", requestId });
      const next = await readReceipts();
      setReceipts(previous => mergeReceipts(previous, next));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Deletion status is temporarily unavailable.");
    } finally { setBusy(false); }
  }

  return <>
  <AccountDataExport projects={scope.available} accountBlocked={scope.accountBlocked} accountRevision={scope.accountRevision}
    statusUnavailable={receipts === null} />
  <section className="panel detail-panel form-stack" aria-labelledby="project-deletion-title">
    <div><h2 id="project-deletion-title">Delete a project</h2>
      <p>Download anything you want to keep before requesting permanent deletion.</p></div>
    {available.length > 0 && receipts && <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      if (busy || !current) return;
      setNotice("");
      setPhrase("");
      setError("");
      setConfirmation({ project: current, operationId: crypto.randomUUID() });
    }}>
      <div className="field form-stack"><label htmlFor={pickerId}>Project to delete</label>
        <select id={pickerId} value={current?.id ?? ""} required disabled={busy} onChange={(event) => setSelected(available.find(item => item.id === event.target.value) ?? null)}>
          <option value="">Choose a project</option>
          {available.map((project) => <option key={project.id} value={project.id}>{projectIdentity(project, true)} · {project.title}</option>)}
        </select></div>
      {current && <p role="status"><strong>{current.title}</strong> · {projectIdentity(current)}</p>}
      <div><button className="button secondary" disabled={busy || !current}>Request project deletion</button></div>
    </form>}
    {receipts === null && <p className="notice warning">Deletion requests are unavailable. Refresh their status to try again.</p>}
    {!busy && scope.unresolved.length > 0 && <div className="notice warning" role="status">
      <p>Waiting for deletion status for {scope.unresolved.map(project => "ID …" + project.id.slice(-8)).join(", ")}.</p>
      <p>Refresh deletion status. If the request still does not appear, reload this page to check your projects before trying again.</p>
    </div>}
    {receipts && receipts.length > 0 && <div className="form-stack">
      <h3>Deletion requests</h3>
      <ul className="form-stack">
        {receipts.map((receipt) => <li key={receipt.id}>
          <p>Project ending in {receipt.project_id.slice(-8)} · {date.format(new Date(receipt.requested_at))} UTC</p>
          {receipt.completed_at ? <p>Deleted from active PenPal data on {date.format(new Date(receipt.completed_at))} UTC.</p>
            : <><p>{receipt.last_failed_at ? "Deletion was interrupted. Your request is saved." : "Deletion requested."}</p>
              <button className="button secondary" type="button" disabled={busy} onClick={() => void review(receipt.id)}>Retry deletion</button></>}
        </li>)}
      </ul>
      <p>Backup copies may remain until the backups expire. Projects you duplicated are separate copies.</p>
    </div>}
    {(receipts === null || scope.unresolved.length > 0 || pending || error || receipts.some(item => item.last_failed_at && !item.completed_at)) && <div><button className="button secondary" type="button" disabled={busy}
      onClick={() => void review()}>Refresh deletion status</button></div>}
    <div role="status">{notice && <p>{notice}</p>}</div>
    {error && !confirmation && <p className="notice warning" role="alert">{error}</p>}
    {confirmation && (canConfirm || attempted) && <Modal title={`Delete ${confirmation.project.title}?`} onClose={() => setConfirmation(null)} dismissible={!busy}>
      <form className="form-stack" onSubmit={(event) => { event.preventDefault(); void queue(); }}>
        <p><strong>{projectIdentity(confirmation.project)}</strong></p>
        <p>This permanently removes the project’s drafts, revisions, sources, notes, datasets and saved files from active PenPal data.</p>
        <p>Separate project copies and files you downloaded remain. PenPal keeps a deletion receipt.
          Backup copies may remain until the backups expire.</p>
        <label className="field">Type DELETE to confirm <input value={phrase} onChange={(event) => setPhrase(event.target.value)}
          autoComplete="off" disabled={busy || !!attempted} required /></label>
        <div role="status">{busy ? "Saving deletion request…" : null}</div>
        {error && <p className="notice warning" role="alert">{error}</p>}
        <div className="heading-actions">
          <button className="button secondary" type="button" disabled={busy} onClick={() => setConfirmation(null)}>{attempted ? "Close" : "Cancel"}</button>
          <button className="button" disabled={busy || !!attempted || phrase !== "DELETE"}>{busy ? "Saving request…" : "Submit deletion request"}</button>
        </div>
      </form>
    </Modal>}
  </section>
  </>;
}

export function PrivateFeedback() {
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "received" | "failed">("idle");
  const operation = useRef<string | null>(null);
  const sending = status === "sending";

  async function send() {
    const operationId = operation.current ?? crypto.randomUUID();
    operation.current = operationId;
    setStatus("sending");
    try {
      await submitAction({ action: "feedback", operationId, message: message.trim() });
      operation.current = null;
      setMessage("");
      setStatus("received");
    } catch {
      setStatus("failed");
    }
  }

  return <section className="panel detail-panel form-stack" aria-labelledby="private-feedback-title">
    <div><h2 id="private-feedback-title">Send feedback</h2>
      <p>PenPal saves your message with your account. Leave out private research details.</p></div>
    <form className="form-stack" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <label className="field">Your feedback
        <textarea value={message} onChange={(event) => {
          setMessage(event.target.value);
          operation.current = null;
          setStatus("idle");
        }} rows={4} maxLength={2000} required disabled={sending} />
      </label>
      <div><button className="button secondary" disabled={sending || !message.trim()}>{sending ? "Sending…" : "Send feedback"}</button></div>
    </form>
    <div role="status">
      {status === "received" && <p>Feedback saved.</p>}
      {status === "failed" && <p className="notice warning">PenPal couldn’t confirm your feedback. Your text is still here. Try again.</p>}
    </div>
  </section>;
}
