"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import { Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import { defaultExportSettings, exportFailure, exportFilename, exportPageSizes, matchesExport, type ExportFormat } from "@/lib/export-settings";
import type { ManuscriptExportPreview } from "@/lib/manuscript-export";
import { reviewResultPath } from "@/lib/review-model";
import { citationStyleLabels, projectPath } from "@/lib/workflow";

const downloadNames = { docx: "DOCX", pdf: "PDF", warnings: "Warning", readiness: "Readiness report" };
const jsonHeaders = { "Content-Type": "application/json" };

function contentCount(count: number | undefined, label: string) {
  return count ? " · " + count + " " + label + (count === 1 ? "" : "s") : "";
}

export function ManuscriptExportDialog({ projectId, version, pendingEdits, onClose, onRecheck }: {
  projectId: string; version: number; pendingEdits: boolean; onClose: () => void;
  onRecheck?: (target: string) => void;
}) {
  const path = "/api/projects/" + projectId + "/export?version=" + version;
  const optionsId = useId();
  const dialogTitle = useRef<HTMLSpanElement>(null);
  const updateButton = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const failedDownload = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<ManuscriptExportPreview>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<ExportFormat>();
  const [changed, setChanged] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [settings, setSettings] = useState(defaultExportSettings);
  const [applied, setApplied] = useState(defaultExportSettings);
  const settingsBody = JSON.stringify(applied);
  const settingsChanged = JSON.stringify(settings) !== settingsBody;
  const updateDisabled = !settingsChanged || Boolean(busy);
  const customSettings = settingsChanged || settingsBody !== JSON.stringify(defaultExportSettings);
  const blockers = preview?.readiness.blockers;
  const canLeave = !busy && !pendingEdits && !changed;
  function confirmLeaving() {
    return canLeave && (!customSettings || window.confirm(
      "Leave export? Your page settings, author line, AI-use statement and appendix choice will reset."));
  }
  const verified = Boolean(preview?.readiness.eligible && confirmed && !changed && !settingsChanged);
  const downloadDisabled = Boolean(busy) || changed || settingsChanged;
  const previewMessage = preview ? `Export preview ready for revision ${preview.version + 1}. ${verified ? "Verified ready." : "Draft."}` :
    "Preparing the export preview…";
  const statusMessage = error ? "" : busy ? `Preparing ${downloadNames[busy]} download…`
    : settingsChanged ? "Update the preview to download your changes." : notice || previewMessage;

  useEffect(() => {
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(15_000);
    void requestJson<ManuscriptExportPreview>(path, {
      method: "POST", body: settingsBody, headers: jsonHeaders, redirect: "error",
      signal: AbortSignal.any([controller.signal, deadline]),
    }).then((data) => {
      if (controller.signal.aborted) return;
      deadline.throwIfAborted();
      if (data.version !== version) throw new Error("The saved revision did not match. Refresh the preview.");
      setPreview(data);
    })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(exportFailure(failure, "preview", deadline.aborted));
      });
    return () => controller.abort();
  }, [path, refresh, settingsBody, version]);

  useEffect(() => {
    const trigger = failedDownload.current ?? (error && !preview && !settingsChanged ? updateButton.current : null);
    failedDownload.current = null;
    if (trigger && document.activeElement === trigger) refreshButton.current?.focus();
  }, [error, preview, settingsChanged]);

  function retryPreview() {
    if (document.activeElement === refreshButton.current) dialogTitle.current?.focus();
    setError("");
    setNotice("");
    setChanged(false);
    setConfirmed(false);
    setPreview(undefined);
    setRefresh((count) => count + 1);
  }

  async function download(format: ExportFormat, trigger: HTMLButtonElement) {
    if (downloadDisabled || !preview || (format === "pdf" && !preview.pdfAvailable)) return;
    setBusy(format);
    setError("");
    setNotice("");
    const deadline = AbortSignal.timeout(30_000);
    function invalidate() {
      failedDownload.current = trigger;
      setChanged(true);
      setConfirmed(false);
    }
    try {
      const approval = verified && format !== "warnings" ? "&ready=1" : "";
      const response = await fetch(path + "&format=" + format + "&preview=" + preview.fingerprint + approval,
        { method: "POST", body: settingsBody, headers: jsonHeaders, signal: deadline, redirect: "error" });
      if (!response.ok) {
        const failure: { error?: string } | null = await response.json().catch(() => null);
        if (response.status === 409 || response.status === 422) invalidate();
        throw new Error(failure?.error ?? "The download could not be prepared.");
      }
      if (!matchesExport(response, format, preview.version, Boolean(approval))) {
        invalidate();
        throw new Error("The file did not match your preview. Refresh the preview before downloading.");
      }
      const body = await response.blob();
      deadline.throwIfAborted();
      if (!body.size) throw new Error("The file was empty. Try the download again.");
      const file = URL.createObjectURL(body);
      const link = document.createElement("a");
      link.href = file;
      link.download = exportFilename(preview.filename, format);
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(file), 60_000);
      setNotice(downloadNames[format] + " download started.");
    } catch (failure) {
      setError(exportFailure(failure, "download", deadline.aborted));
    } finally {
      setBusy(undefined);
    }
  }

  return <Modal title={<span ref={dialogTitle} tabIndex={-1}>Export manuscript</span>} onClose={onClose} dismissible={!busy}>
    {pendingEdits && <p className="notice warning">Save current edits and reopen export to include them.</p>}
    <div className="form-stack">
      {preview && <div className="export-summary">
        <h3>{preview.title}</h3>
        <p>Revision {preview.version + 1} · {citationStyleLabels[preview.style]} · {verified ? "Verified ready" : "Draft"}</p>
        <p>{preview.referenceCount} {preview.referenceCount === 1 ? "cited reference" : "cited references"}
          {contentCount(preview.tableCount, "table")}{contentCount(preview.figureCount, "figure")}{contentCount(preview.footnoteCount, "footnote")}
        </p>
        {Boolean(preview.figureCount) && <p>Word keeps the exact values editable. Its bars are static and stay the same size if you change a value.</p>}
        {Boolean(preview.footnoteCount) && <p>Word uses native footnotes. The PDF lists numbered endnotes under Notes.</p>}
      </div>}
      <details className="panel detail-panel export-details">
        <summary>Page and appendix options</summary>
        <div className="form-stack export-options">
          <div className="field">
            <label htmlFor={optionsId + "-paper"}>Page size</label>
            <select id={optionsId + "-paper"} value={settings.pageSize} disabled={Boolean(busy)} onChange={(event) => {
              const pageSize = event.target.value;
              if (pageSize === "a4" || pageSize === "letter") setSettings((previous) => ({ ...previous, pageSize }));
            }}>{Object.entries(exportPageSizes).map(([size, { label }]) => <option value={size} key={size}>{label}</option>)}</select>
          </div>
          <div className="field">
            <label htmlFor={optionsId + "-author"}>Author line (optional)</label>
            <input id={optionsId + "-author"} maxLength={240} disabled={Boolean(busy)} value={settings.authorLine}
              onChange={(event) => setSettings((previous) => ({ ...previous, authorLine: event.target.value }))} />
          </div>
          <div className="field">
            <label htmlFor={optionsId + "-disclosure"}>AI-use statement (optional)</label>
            <textarea id={optionsId + "-disclosure"} rows={3} maxLength={2400} disabled={Boolean(busy)} value={settings.aiStatement}
              onChange={(event) => setSettings((previous) => ({ ...previous, aiStatement: event.target.value }))} />
          </div>
          <label className="export-confirmation"><input type="checkbox" checked={settings.evidenceAudit} disabled={Boolean(busy)}
            aria-describedby={optionsId + "-audit-note"}
            onChange={(event) => setSettings((previous) => ({ ...previous, evidenceAudit: event.target.checked }))} />Include evidence audit</label>
          <p className="profile-field-note" id={optionsId + "-audit-note"}>
            The appendix lists cited sources, findings and suggested fixes. Private claim review notes stay in PenPal.
          </p>
          <div><button ref={updateButton} className="button secondary" type="button" aria-disabled={updateDisabled || undefined} onClick={() => {
            if (updateDisabled) return;
            setApplied(settings);
            retryPreview();
          }}>Update preview</button></div>
        </div>
      </details>
      {customSettings && <p className="profile-field-note">Closing export resets your page and appendix options, including the author line and AI-use statement.</p>}
      {preview && <>
        <p>{exportPageSizes[preview.pageSize].label} · 1-inch margins</p>
        {preview.outline.length > 0 && <details className="panel detail-panel export-details" open>
          <summary>Manuscript outline</summary>
          <ul>{preview.outline.map(({ id, title, level }, index) => <li key={id + "-" + index} className={level === 2 ? "export-subheading" : undefined}>{title}</li>)}</ul>
        </details>}
        {preview.warnings.length ? <details className="panel detail-panel export-details" open>
          <summary>{preview.warnings.length} {preview.warnings.length === 1 ? "export warning" : "export warnings"}</summary>
          <ul>{preview.warnings.map(({ title, message }, index) => <li key={index}><strong>{title}</strong><p>{message}</p></li>)}</ul>
        </details> : <p>No citation or formatting warnings were detected for this export.</p>}
        {!changed && blockers && blockers.total > 0 && <details className="panel detail-panel export-details" open>
          <summary>Findings blocking verified export ({blockers.total})</summary>
          {!blockers.current && <p>This is an earlier revision. Open the current review to check what still needs work.</p>}
          <ul>{blockers.items.map(({ category, severity, paragraph, reassessment, recheck, reportedResult, claimOrdinal, target }, index) =>
            <li key={index}>
              <strong>{category}{paragraph && " · Paragraph " + paragraph}</strong>
              <p>{reassessment ? "Evidence was removed. Recheck the claim or revise the wording."
                : reportedResult ? "Compare result " + reportedResult.ordinal + " with the saved analysis."
                : claimOrdinal ? "Review the evidence for claim check " + claimOrdinal + "."
                : severity === "critical" ? "Correct this finding and refresh manuscript review."
                : "Review the finding and record a decision."}</p>
              {blockers.current && canLeave && recheck && onRecheck &&
                <button className="text-button inline-link" type="button"
                  onClick={() => { if (confirmLeaving()) onRecheck(recheck); }}>
                  Open required check {index + 1}<span className="sr-only"> in paragraph {paragraph}</span>
                </button>}
              {blockers.current && canLeave && reportedResult && <Link className="inline-link" prefetch={false}
                href={reviewResultPath(projectId, preview.version, reportedResult.page, reportedResult.ordinal)}
                onNavigate={event => { if (!confirmLeaving()) event.preventDefault(); }}>
                Compare reported result {reportedResult.ordinal}
              </Link>}
              {blockers.current && canLeave && target && <Link className="inline-link" prefetch={false}
                href={projectPath(projectId, "review") + "#" + target}
                onNavigate={event => { if (!confirmLeaving()) event.preventDefault(); }}>
                Open review finding {index + 1}<span className="sr-only"> · {category}{paragraph && " · Paragraph " + paragraph}</span>
              </Link>}
            </li>)}</ul>
          {blockers.total > blockers.items.length && <p>The readiness report lists all {blockers.total} blocking findings.</p>}
        </details>}
        <details className="panel detail-panel export-details" open>
          <summary>Readiness checklist</summary>
          <ul>{preview.readiness.checks.map(({ label, detail, passed }) => <li key={label}>
            <strong>{passed ? "Passed" : "Needs attention"} · {label}</strong><p>{detail}</p>
          </li>)}</ul>
          {preview.readiness.eligible ? <label className="export-confirmation">
            <input type="checkbox" checked={confirmed && !settingsChanged} disabled={downloadDisabled} onChange={(event) => setConfirmed(event.target.checked)} />
            I reviewed the checklist for this saved revision.
          </label> : canLeave && <p className="export-confirmation"><Link className="inline-link" prefetch={false}
            onNavigate={event => { if (!confirmLeaving()) event.preventDefault(); }}
            href={projectPath(projectId, "review")}>Open current manuscript review</Link></p>}
          <p className="profile-field-note">Readiness reflects PenPal’s manuscript checks.</p>
        </details>
      </>}
      <div className="export-downloads">
        <p className={error ? "sr-only" : "export-download-status"} role="status" aria-atomic="true">{statusMessage}</p>
        <div className={error ? "notice warning" : "sr-only"}>
          <p role="alert" aria-atomic="true">{error}</p>
          {error && (!preview || changed) && <button className="text-button inline-link" type="button" ref={refreshButton}
            onClick={retryPreview}>Refresh preview</button>}
        </div>
        {preview && <div className="dialog-actions">
          {preview.warnings.length > 0 && <button className="button secondary" type="button" aria-disabled={downloadDisabled || undefined}
            onClick={(event) => void download("warnings", event.currentTarget)}>Download warnings</button>}
          <button className="button secondary" type="button" aria-disabled={downloadDisabled || undefined}
            onClick={(event) => void download("readiness", event.currentTarget)}>Download readiness report</button>
          <button className="button primary" type="button" aria-disabled={downloadDisabled || undefined}
            onClick={(event) => void download("docx", event.currentTarget)}>
            <Download size={17} aria-hidden="true" />{verified ? "Download DOCX" : "Download draft DOCX"}
          </button>
          <button className="button secondary" type="button" disabled={!preview.pdfAvailable} aria-disabled={downloadDisabled || undefined}
            onClick={(event) => void download("pdf", event.currentTarget)}>
            <Download size={17} aria-hidden="true" />{verified ? "Download PDF" : "Download draft PDF"}
          </button>
        </div>}
      </div>
    </div>
  </Modal>;
}
