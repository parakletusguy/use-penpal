"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import type { ManuscriptExportPreview } from "@/lib/manuscript-export";
import { citationStyleLabels } from "@/lib/workflow";

type DownloadFormat = "docx" | "warnings";

export function ManuscriptExportDialog({ projectId, version, pendingEdits, onClose }: {
  projectId: string; version: number; pendingEdits: boolean; onClose: () => void;
}) {
  const path = "/api/projects/" + projectId + "/export?version=" + version;
  const [preview, setPreview] = useState<ManuscriptExportPreview>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<DownloadFormat>();
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<ManuscriptExportPreview>(path, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then((data) => { if (!controller.signal.aborted) setPreview(data); })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "The export could not be previewed.");
      });
    return () => controller.abort();
  }, [path, refresh]);

  function retryPreview() {
    setError("");
    setNotice("");
    setChanged(false);
    setPreview(undefined);
    setRefresh((count) => count + 1);
  }

  async function download(format: DownloadFormat) {
    if (busy || changed || !preview) return;
    setBusy(format);
    setError("");
    setNotice("");
    try {
      const response = await fetch(path + "&format=" + format + "&preview=" + preview.fingerprint, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) {
        if (response.status === 409) setChanged(true);
        const failure: { error?: string } | null = await response.json().catch(() => null);
        throw new Error(failure?.error ?? "The download could not be prepared.");
      }
      const file = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = file;
      link.download = format === "docx" ? preview.filename : preview.filename.replace(/\.docx$/, " - warnings.txt");
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(file), 60_000);
      setNotice(format === "docx" ? "DOCX download started." : "Warning download started.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The download could not be prepared.");
    } finally {
      setBusy(undefined);
    }
  }

  return <Modal title="Export manuscript" onClose={onClose} dismissible={!busy}>
    {pendingEdits && <p className="notice warning">Save current edits and reopen export to include them.</p>}
    {!preview && !error && <p role="status">Preparing the export preview…</p>}
    {error && <div className="notice warning" role="alert">
      <p>{error}</p>
      {(!preview || changed) && <button className="text-button inline-link" type="button" onClick={retryPreview}>Refresh preview</button>}
    </div>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {preview && <div className="form-stack">
      <div className="export-summary">
        <h3>{preview.title}</h3>
        <p>Revision {preview.version + 1} · {citationStyleLabels[preview.style]} · Draft</p>
        <p>{preview.referenceCount} {preview.referenceCount === 1 ? "cited reference" : "cited references"}</p>
      </div>
      {preview.outline.length > 0 && <details className="panel detail-panel export-details" open>
        <summary>Manuscript outline</summary>
        <ul>{preview.outline.map(({ id, title, level }, index) => <li key={id + "-" + index} className={level === 2 ? "export-subheading" : undefined}>{title}</li>)}</ul>
      </details>}
      {preview.warnings.length ? <details className="panel detail-panel export-details" open>
        <summary>{preview.warnings.length} {preview.warnings.length === 1 ? "export warning" : "export warnings"}</summary>
        <ul>{preview.warnings.map(({ title, message }, index) => <li key={index}><strong>{title}</strong><p>{message}</p></li>)}</ul>
      </details> : <p>No citation or formatting warnings were detected for this export.</p>}
      <div className="dialog-actions">
        {preview.warnings.length > 0 && <button className="button secondary" type="button" disabled={Boolean(busy) || changed}
          onClick={() => void download("warnings")}>Download warnings</button>}
        <button className="button primary" type="button" disabled={Boolean(busy) || changed} onClick={() => void download("docx")}>
          <Download size={17} aria-hidden="true" />{busy === "docx" ? "Preparing DOCX…" : "Download DOCX"}
        </button>
      </div>
    </div>}
  </Modal>;
}
