"use client";

import { confirmAccountDeletion, readAccountReceipt, retryAccountDeletion, sendDeletionCode,
  EmailCodesUnavailable, UnconfirmedCodeDelivery, UnconfirmedDeletion } from "@/lib/account-deletion-client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Modal } from "@/components/primitives";
import {
  deletionReceiptKey, deletionReceiptPattern, deletionReceiptUrl, type AccountDeletionReceipt,
} from "@/lib/deletion-receipt";
import { clearOwnerDrafts } from "@/lib/local-draft";
import { codesUnavailable, digitCount, emailCodeError, emailCodeHint, emailCodePattern, type EmailCodeLength } from "@/lib/email-code";

function restoreReceipt(ownerId: string) {
  try {
    const value = sessionStorage.getItem(deletionReceiptKey + ":" + ownerId) ?? "";
    if (deletionReceiptPattern.test(value)) return value;
  } catch { /* The private link also works without browser storage. */ }
  return "";
}

function rememberReceipt(ownerId: string, token: string) {
  try { sessionStorage.setItem(deletionReceiptKey + ":" + ownerId, token); }
  catch { /* The form keeps its own copy until the browser follows the link. */ }
}

function forgetPendingReceipt(ownerId: string, token: string) {
  try {
    const key = deletionReceiptKey + ":" + ownerId + ":pending";
    if (sessionStorage.getItem(key) === token) sessionStorage.removeItem(key);
  } catch { /* A receipt link also works without storage. */ }
}

function makeReceipt() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function AccountDeletionControl({ ownerId, codeLength: initialLength }: { ownerId: string; codeLength: EmailCodeLength | null }) {
  const stored = useSyncExternalStore(subscribe, () => restoreReceipt(ownerId), emptyToken);
  const pending = useSyncExternalStore(subscribe, () => restoreReceipt(ownerId + ":pending"), emptyToken);
  const [deliveryUnknown, setDeliveryUnknown] = useState(false);
  const [step, setStep] = useState<"closed" | "review" | "code">("closed");
  const [codeLength, setCodeLength] = useState(initialLength);
  const [code, setCode] = useState("");
  const codeHint = codeLength ? emailCodeHint(code, codeLength) : codesUnavailable;
  const [phrase, setPhrase] = useState("");
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function handleUnavailable(error: unknown) {
    if (error instanceof EmailCodesUnavailable) {
      setDeliveryUnknown(false);
      setCode("");
      setPhrase("");
      setStep("review");
    }
  }

  async function sendCode() {
    setBusy(true);
    setError("");
    setDeliveryUnknown(false);
    try {
      setCodeLength(await sendDeletionCode(ownerId));
      setCode("");
      setStep("code");
    } catch (error) {
      setDeliveryUnknown(error instanceof UnconfirmedCodeDelivery);
      handleUnavailable(error);
      setError(error instanceof Error ? error.message : "The code could not be sent.");
    } finally { setBusy(false); }
  }

  async function confirm() {
    setBusy(true);
    setError("");
    // A saved link is only for looking up the old request. Never bind it to a new confirmation.
    const token = receipt || makeReceipt();
    setReceipt(token);
    rememberReceipt(ownerId + ":pending", token);
    try {
      if (!codeLength) throw new Error(codesUnavailable);
      await confirmAccountDeletion({ expectedOwnerId: ownerId, code, confirmation: phrase, receipt: token }, fetch, codeLength);
      rememberReceipt(ownerId, token);
      forgetPendingReceipt(ownerId, token);
      clearOwnerDrafts(ownerId);
      window.location.replace(deletionReceiptUrl(token));
    } catch (error) {
      handleUnavailable(error);
      if (!(error instanceof UnconfirmedDeletion)) {
        forgetPendingReceipt(ownerId, token);
        setReceipt("");
      }
      setError(error instanceof Error ? error.message : "The request could not be confirmed.");
    } finally { setBusy(false); }
  }

  return <section className="panel detail-panel form-stack" aria-labelledby="account-deletion-title">
    <div><h2 id="account-deletion-title">Delete your account</h2>
      <p>Export anything you want to keep before requesting permanent deletion.</p></div>
    <div className="heading-actions">
      {!codeLength && <p role="status" className="notice warning">{codesUnavailable}</p>}
      <button className="button secondary" type="button" disabled={!codeLength} onClick={() => {
        setError("");
        setCode("");
        setPhrase("");
        setDeliveryUnknown(false);
        setReceipt("");
        setStep("review");
      }}>Request account deletion</button>
      {stored && <a href={deletionReceiptUrl(stored)}>Check a deletion receipt</a>}
      {pending && step === "closed" && <a href={deletionReceiptUrl(pending)}>Check a pending request</a>}
    </div>
    {codeLength && step !== "closed" && <Modal title="Delete your PenPal account?" onClose={() => setStep("closed")} dismissible={!busy}>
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
              inputMode="numeric" pattern={emailCodePattern(codeLength)} title={`Enter exactly ${digitCount(codeLength)} digits`}
              aria-describedby="deletion-code-hint" aria-invalid={codeHint ? true : undefined} disabled={busy} required />
          </label>
          <p id="deletion-code-hint" role="status" className={codeHint ? "notice warning" : "sr-only"}>{codeHint}</p>
          <label className="field">Type DELETE to confirm
            <input value={phrase} onChange={(event) => setPhrase(event.target.value)} autoComplete="off" disabled={busy} required />
          </label>
          <div><button type="button" className="button secondary" disabled={busy} onClick={() => void sendCode()}>Send a new code</button></div>
        </>}
        {error && <p role="alert" className="notice warning">{error}</p>}
        {step === "review" && deliveryUnknown && <button type="button" className="button secondary"
          onClick={() => { setStep("code"); setError(""); }}>I already have a code</button>}
        {receipt && error && <a href={deletionReceiptUrl(receipt)}>Check whether the request was saved</a>}
        <div className="heading-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={() => setStep("closed")}>Cancel</button>
          <button className="button" disabled={busy || (step === "code" && (!!emailCodeError(code, codeLength) || phrase !== "DELETE"))}>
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
const readToken = () => window.location.hash.slice(1);
const emptyToken = () => "";
const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

function ReceiptStatus({ token }: { token: string }) {
  const [receipt, setReceipt] = useState<AccountDeletionReceipt | null>(null);
  const [error, setError] = useState("");
  const [check, setCheck] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [followingRetry, setFollowingRetry] = useState(false);
  const waiting = !receipt || receipt.state === "requested" || receipt.state === "processing"
    || (followingRetry && receipt.state === "interrupted");

  useEffect(() => {
    if (!waiting || retrying) return;
    const controller = new AbortController();
    let checks = 0;
    let timer: number | undefined;
    async function read() {
      try {
        const next = await readAccountReceipt(token, controller.signal);
        if (controller.signal.aborted) return;
        setReceipt(next);
        setError("");
        // The worker starts after the retry response. A first read may still show the previous interruption.
        const starting = followingRetry && next.state === "interrupted" && checks < 3;
        if ((starting || next.state === "requested" || next.state === "processing") && ++checks < 45) {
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
  }, [check, token, waiting, retrying, followingRetry]);

  async function retry() {
    setRetrying(true);
    setError("");
    try {
      const next = await retryAccountDeletion(token);
      // Retry only schedules the worker. Let the next receipt read report its actual state.
      setFollowingRetry(next.state === "interrupted");
      setReceipt(next.state === "completed" ? next : null);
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
        setFollowingRetry(false);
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
