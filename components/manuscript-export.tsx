"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import { Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import type { ManuscriptExportPreview } from "@/lib/manuscript-export";
import { citationStyleLabels, projectPath } from "@/lib/workflow";

type DownloadFormat = "docx" | "warnings" | "readiness";

const downloadNames = { docx: "DOCX", warnings: "Warning", readiness: "Readiness report" };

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
  const [confirmed, setConfirmed] = useState(false);
  const verified = Boolean(preview?.readiness.eligible && confirmed && !changed);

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
    setConfirmed(false);
    setPreview(undefined);
    setRefresh((count) => count + 1);
  }

  async function download(format: DownloadFormat) {
    if (busy || changed || !preview) return;
    setBusy(format);
    setError("");
    setNotice("");
    try {
      const approval = verified && format !== "warnings" ? "&ready=1" : "";
      const response = await fetch(path + "&format=" + format + "&preview=" + preview.fingerprint + approval,
        { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) {
        if (response.status === 409) setChanged(true);
        const failure: { error?: string } | null = await response.json().catch(() => null);
        throw new Error(failure?.error ?? "The download could not be prepared.");
      }
      const file = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = file;
      link.download = format === "docx" ? preview.filename : preview.filename.replace(/\.docx$/, ` - ${format}.txt`);
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(file), 60_000);
      setNotice(downloadNames[format] + " download started.");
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
        <p>Revision {preview.version + 1} · {citationStyleLabels[preview.style]} · {verified ? "Verified ready" : "Draft"}</p>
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
      <details className="panel detail-panel export-details" open>
        <summary>Readiness checklist</summary>
        <ul>{preview.readiness.checks.map(({ label, detail, passed }) => <li key={label}>
          <strong>{passed ? "Passed" : "Needs attention"} · {label}</strong><p>{detail}</p>
        </li>)}</ul>
        {preview.readiness.eligible ? <label className="export-confirmation">
          <input type="checkbox" checked={confirmed} disabled={Boolean(busy) || changed} onChange={(event) => setConfirmed(event.target.checked)} />
          I reviewed the checklist for this saved revision.
        </label> : <p className="export-confirmation"><Link className="inline-link" href={projectPath(projectId, "review")}>Open current manuscript review</Link></p>}
        <p className="profile-field-note">Readiness reflects PenPal’s manuscript checks.</p>
      </details>
      <div className="dialog-actions">
        {preview.warnings.length > 0 && <button className="button secondary" type="button" disabled={Boolean(busy) || changed}
          onClick={() => void download("warnings")}>Download warnings</button>}
        <button className="button secondary" type="button" disabled={Boolean(busy) || changed}
          onClick={() => void download("readiness")}>{busy === "readiness" ? "Preparing report…" : "Download readiness report"}</button>
        <button className="button primary" type="button" disabled={Boolean(busy) || changed} onClick={() => void download("docx")}>
          <Download size={17} aria-hidden="true" />{busy === "docx" ? "Preparing DOCX…" : verified ? "Download DOCX" : "Download draft DOCX"}
        </button>
      </div>
    </div>}
  </Modal>;
}
