import { useState } from "react";
import { Download } from "lucide-react";
import { Modal } from "@/components/primitives";
import type { UnsupportedDraft } from "@/lib/local-draft";

export function IncompatibleDraft({ title, copy }: { title: string; copy: UnsupportedDraft }) {
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  function download() {
    setMessage("");
    setError("");
    try {
      const link = document.createElement("a");
      if (!("download" in link)) throw new Error();
      // Preserve the original serialization, including unfamiliar fields or incomplete JSON.
      const url = URL.createObjectURL(new Blob([copy.raw], { type: "application/json;charset=utf-8" }));
      try {
        link.href = url;
        link.download = "penpal-local-draft-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json";
        document.body.appendChild(link);
        link.click();
        setMessage("Check that the file is in your downloads before discarding this copy.");
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch {
      setError("The download could not start. Keep this tab open and try again.");
    }
  }

  function discard() {
    if (!copy.discard()) {
      setConfirming(false);
      setError("The copy changed or browser storage is unavailable. Nothing was discarded. Reload to check again.");
      return;
    }
    window.location.reload();
  }

  return <section className="panel detail-panel form-stack" aria-labelledby="local-draft-heading">
    <div><h1 id="local-draft-heading">Protect your local draft</h1><p>{title}</p></div>
    <p className="notice warning" role="alert">
      This editor can’t read the draft in this tab. Editing and autosave are paused to protect your work.
    </p>
    <p>Download the original data before closing this tab or signing out. It may contain private research
      and may need a compatible version of PenPal to open. The download stays on your device.</p>
    <div className="chapter-actions">
      <button className="button primary" type="button" onClick={download}>
        <Download size={17} aria-hidden="true" />Download local draft (.json)
      </button>
      <button className="button secondary" type="button" onClick={() => setConfirming(true)}>Discard local copy…</button>
    </div>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    {confirming && <Modal title="Discard this local draft?" onClose={() => setConfirming(false)}>
      <p>Unsaved edits to <strong>{title}</strong> in this tab will be lost. This cannot be undone.
        The project’s saved revisions will stay intact.</p>
      <div className="dialog-actions">
        <button type="button" className="button secondary" onClick={() => setConfirming(false)}>Keep local copy</button>
        <button type="button" className="button primary" onClick={discard}>Discard and reopen saved draft</button>
      </div>
    </Modal>}
  </section>;
}
