"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Modal } from "@/components/primitives";
import {
  deletionReceiptKey, deletionReceiptPattern, deletionReceiptUrl, type AccountDeletionReceipt,
} from "@/lib/deletion-receipt";
import { clearLocalDrafts } from "@/lib/local-draft";
import { emailCodeError, emailCodeHint, emailCodePattern } from "@/lib/email-code";

async function send(action: object, signal?: AbortSignal) {
  const response = await fetch("/api/account/deletion", { method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? "The request could not be completed.");
  return result;
}

function restoreReceipt() {
  try {
    const value = sessionStorage.getItem(deletionReceiptKey) ?? "";
    if (deletionReceiptPattern.test(value)) return value;
  } catch { /* The private link also works without browser storage. */ }
  return "";
}

function makeReceipt() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function AccountDeletionControl() {
  const [step, setStep] = useState<"closed" | "review" | "code">("closed");
  const [code, setCode] = useState("");
  const codeHint = emailCodeHint(code);
  const [phrase, setPhrase] = useState("");
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function sendCode() {
    setBusy(true);
    setError("");
    try {
      await send({ action: "send-code" });
      setCode("");
      setStep("code");
    } catch (error) {
      setError(error instanceof Error ? error.message : "The code could not be sent.");
    } finally { setBusy(false); }
  }

  async function confirm() {
    setBusy(true);
    setError("");
    const token = receipt || restoreReceipt() || makeReceipt();
    setReceipt(token);
    try { sessionStorage.setItem(deletionReceiptKey, token); }
    catch { /* Keep the receipt in this form when browser storage is unavailable. */ }
    try {
      await send({ action: "confirm", code, confirmation: phrase, receipt: token });
      clearLocalDrafts();
      window.location.replace(deletionReceiptUrl(token));
    } catch (error) {
      setError(error instanceof Error ? error.message : "The request could not be confirmed.");
    } finally { setBusy(false); }
  }

  return <section className="panel detail-panel form-stack" aria-labelledby="account-deletion-title">
    <div><h2 id="account-deletion-title">Delete your account</h2>
      <p>Export anything you want to keep before requesting permanent deletion.</p></div>
    <div className="heading-actions">
      <button className="button secondary" type="button" onClick={() => {
        setError("");
        setPhrase("");
        setStep("review");
      }}>Request account deletion</button>
      <Link href="/privacy/deletion">Check a deletion receipt</Link>
    </div>
    {step !== "closed" && <Modal title="Delete your PenPal account?" onClose={() => setStep("closed")} dismissible={!busy}>
      <form className="form-stack" onSubmit={(event) => {
        event.preventDefault();
        if (step === "code") void confirm();
        else void sendCode();
      }}>
        <p>This permanently removes your PenPal account, projects, drafts, sources, datasets, feedback, and saved files from active storage. Backup copies may remain until the backups expire.</p>
        <p>PenPal signs you out after saving the request. A private receipt shows when deletion is complete.</p>
        {step === "code" && <>
          <label className="field">Verification code
            <input value={code} onChange={(event) => setCode(event.target.value)} autoComplete="one-time-code"
              inputMode="numeric" pattern={emailCodePattern} title="Enter exactly six digits"
              aria-describedby="deletion-code-hint" aria-invalid={codeHint ? true : undefined} disabled={busy} required />
          </label>
          <p id="deletion-code-hint" role="status" className={codeHint ? "notice warning" : "sr-only"}>{codeHint}</p>
          <label className="field">Type DELETE to confirm
            <input value={phrase} onChange={(event) => setPhrase(event.target.value)} autoComplete="off" disabled={busy} required />
          </label>
          <div><button type="button" className="button secondary" disabled={busy} onClick={() => void sendCode()}>Send a new code</button></div>
        </>}
        {error && <p role="alert" className="notice warning">{error}</p>}
        {receipt && error && <a href={deletionReceiptUrl(receipt)}>Check whether the request was saved</a>}
        <div className="heading-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={() => setStep("closed")}>Cancel</button>
          <button className="button" disabled={busy || (step === "code" && (!!emailCodeError(code) || phrase !== "DELETE"))}>
            {step === "review" ? "Send verification code" : "Confirm account deletion"}
          </button>
        </div>
      </form>
    </Modal>}
  </section>;
}

const subscribe = (callback: () => void) => {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
};
const readToken = () => window.location.hash.slice(1) || restoreReceipt();
const emptyToken = () => "";
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function ReceiptStatus({ token }: { token: string }) {
  const [receipt, setReceipt] = useState<AccountDeletionReceipt | null>(null);
  const [error, setError] = useState("");
  const [check, setCheck] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const waiting = !receipt || receipt.state === "requested" || receipt.state === "processing";

  useEffect(() => {
    if (!waiting) return;
    const controller = new AbortController();
    let checks = 0;
    let timer: number | undefined;
    async function read() {
      try {
        const response = await send({ action: "read", receipt: token }, controller.signal);
        if (controller.signal.aborted) return;
        const next = response.receipt as AccountDeletionReceipt;
        setReceipt(next);
        setError("");
        if ((next.state === "requested" || next.state === "processing") && ++checks < 45) {
          timer = window.setTimeout(read, 3000);
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "The receipt is unavailable.");
      }
    }
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [check, token, waiting]);

  async function retry() {
    setRetrying(true);
    setError("");
    try {
      const response = await send({ action: "retry", receipt: token });
      const next = response.receipt as AccountDeletionReceipt;
      setReceipt(next.state === "completed" ? next : { ...next, state: "processing" });
      setCheck((count) => count + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Processing could not be resumed.");
    } finally { setRetrying(false); }
  }

  return <section className="panel detail-panel form-stack" aria-labelledby="receipt-status-title">
    <h2 id="receipt-status-title">Request status</h2>
    <div role="status">
      {receipt?.state === "completed" && receipt.completedAt
        ? <p>Your account and its research data were deleted from active storage on {date.format(new Date(receipt.completedAt))} UTC.</p>
        : receipt ? <p>{receipt.state === "interrupted" ? "Deletion was interrupted. Your request is saved."
          : receipt.state === "processing" ? "Deletion is processing." : "Deletion was requested."}</p>
          : !error && <p>Checking your receipt…</p>}
    </div>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {receipt?.state !== "completed" && <div className="heading-actions">
      {(receipt?.state === "requested" || receipt?.state === "interrupted") &&
        <button type="button" className="button" disabled={retrying} onClick={() => void retry()}>Continue deletion</button>}
      <button type="button" className="button secondary" disabled={retrying} onClick={() => {
        setReceipt(null);
        setError("");
        setCheck((count) => count + 1);
      }}>Refresh status</button>
    </div>}
    {receipt && <p>Keep your <a href={deletionReceiptUrl(token)}>private receipt link</a> to check this status later. Backup copies may remain until the backups expire.</p>}
  </section>;
}

export function AccountDeletionStatus() {
  const token = useSyncExternalStore(subscribe, readToken, emptyToken);
  return deletionReceiptPattern.test(token)
    ? <ReceiptStatus key={token} token={token} />
    : <p>Open the private link from your account deletion request.</p>;
}
