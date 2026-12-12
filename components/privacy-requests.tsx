"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Modal } from "@/components/primitives";
import type { DeletionReceipt } from "@/lib/privacy-requests";

const endpoint = "/api/account/privacy";
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

async function readReceipts(signal?: AbortSignal) {
  const response = await fetch(endpoint, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Deletion status is temporarily unavailable.");
  const { receipts } = await response.json() as { receipts: DeletionReceipt[] };
  return receipts;
}

async function submitAction(action: object) {
  const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? "The request could not be completed.");
  return result;
}

type Project = { id: string; title: string; lifecycle: string; created_at: string };

export function ProjectDeletion({ projects, initialReceipts }: {
  projects: Project[] | null;
  initialReceipts: DeletionReceipt[] | null;
}) {
  const [receipts, setReceipts] = useState(initialReceipts);
  const [selected, setSelected] = useState("");
  const [confirmation, setConfirmation] = useState<{ project: Project; operationId: string } | null>(null);
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const pickerId = useId();
  const pending = receipts?.some((receipt) => !receipt.completed_at && !receipt.last_failed_at);

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    let remaining = 12;
    const timer = window.setInterval(() => {
      if (--remaining <= 0) window.clearInterval(timer);
      void readReceipts(controller.signal).then(setReceipts).catch(() => {});
    }, 2500);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [pending]);

  const requested = new Set(receipts?.map((receipt) => receipt.project_id + receipt.project_created_at));
  const available = projects?.filter((project) => !requested.has(project.id + project.created_at)) ?? [];
  const current = available.find((project) => project.id === selected) ?? available[0];

  async function queue() {
    if (!confirmation || phrase !== "DELETE") return;
    setBusy(true);
    setError("");
    try {
      await submitAction({ action: "delete-project", projectId: confirmation.project.id, operationId: confirmation.operationId, confirmation: phrase });
      setConfirmation(null);
      setNotice("Deletion request saved.");
      setReceipts(await readReceipts());
    } catch (error) {
      setError(error instanceof Error ? error.message : "The deletion request could not be saved.");
    } finally { setBusy(false); }
  }

  async function review(requestId?: string) {
    setBusy(true);
    setError("");
    try {
      if (requestId) await submitAction({ action: "retry-deletion", requestId });
      setReceipts(await readReceipts());
    } catch (error) {
      setError(error instanceof Error ? error.message : "Deletion status is temporarily unavailable.");
    } finally { setBusy(false); }
  }

  return <section className="panel detail-panel form-stack" aria-labelledby="project-deletion-title">
    <div><h2 id="project-deletion-title">Delete a project</h2>
      <p>Download anything you want to keep before requesting permanent deletion.</p></div>
    {current && receipts && <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      setPhrase("");
      setError("");
      setConfirmation({ project: current, operationId: crypto.randomUUID() });
    }}>
      <div className="field"><label htmlFor={pickerId}>Project to delete</label>
        <select id={pickerId} value={current.id} disabled={busy} onChange={(event) => setSelected(event.target.value)}>
          {available.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
        </select></div>
      <div><button className="button secondary" disabled={busy}>Request project deletion</button></div>
    </form>}
    {receipts === null && <p className="notice warning">Deletion requests are unavailable. Refresh their status to try again.</p>}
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
    {(receipts === null || pending) && <div><button className="button secondary" type="button" disabled={busy}
      onClick={() => void review()}>Refresh deletion status</button></div>}
    <div role="status">{notice && <p>{notice}</p>}</div>
    {error && !confirmation && <p className="notice warning" role="alert">{error}</p>}
    {confirmation && <Modal title={`Delete ${confirmation.project.title}?`} onClose={() => setConfirmation(null)} dismissible={!busy}>
      <form className="form-stack" onSubmit={(event) => { event.preventDefault(); void queue(); }}>
        <p>This permanently removes the project’s drafts, revisions, sources, notes, datasets, and saved files from active PenPal data. Backup copies may remain until the backups expire.</p>
        <label className="field">Type DELETE to confirm <input value={phrase} onChange={(event) => setPhrase(event.target.value)}
          autoComplete="off" disabled={busy} required /></label>
        {error && <p className="notice warning" role="alert">{error}</p>}
        <div className="heading-actions">
          <button className="button secondary" type="button" disabled={busy} onClick={() => setConfirmation(null)}>Cancel</button>
          <button className="button" disabled={busy || phrase !== "DELETE"}>{busy ? "Saving request…" : "Submit deletion request"}</button>
        </div>
      </form>
    </Modal>}
  </section>;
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
      {status === "failed" && <p className="notice warning">Feedback could not be saved. Try again.</p>}
    </div>
  </section>;
}
