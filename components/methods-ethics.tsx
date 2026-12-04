"use client";

import { useEffect, useId, useState } from "react";
import { Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import { ethicsFilePurpose, manuscriptMaxBytes, type ManuscriptImportSummary } from "@/lib/manuscript-import";
import { approvalLabels, approvalStates, blankMethodsEthics, checklistLabels, checklistStates,
  ethicsFilePath, ethicsGuidance, ethicsTopics, type MethodsEthics } from "@/lib/methods-ethics";

type Archive = { imports: Pick<ManuscriptImportSummary, "id" | "file_name">[]; next: number | null };
const failureMessage = (error: unknown) => error instanceof Error ? error.message : "The supporting file could not be opened.";

function EthicsFilePicker({ projectId, onClose, onSelect }: {
  projectId: string; onClose: () => void; onSelect: (id: string) => void;
}) {
  const fileId = useId();
  const path = "/api/projects/" + projectId + "/imports";
  const [archive, setArchive] = useState<Archive>();
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    void requestJson<Archive>(path + "?kind=ethics", { signal }).then((result) => {
      if (!controller.signal.aborted) setArchive(result);
    }).catch((fault: unknown) => {
      if (!controller.signal.aborted) setLoadError(failureMessage(fault));
    });
    return () => controller.abort();
  }, [path]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try { await action(); }
    catch (fault) { setError(failureMessage(fault)); }
    finally { setBusy(false); }
  }

  function upload() {
    if (!file) return;
    if (file.size > manuscriptMaxBytes) { setError("Choose a file up to 3 MB."); return; }
    void run(async () => {
      const { manuscript } = await requestJson<{ manuscript: ManuscriptImportSummary }>(path, { method: "POST",
        body: file, signal: AbortSignal.timeout(25_000), headers: {
          "Content-Type": "application/octet-stream", "X-PenPal-File-Name": encodeURIComponent(file.name),
          "X-PenPal-File-Purpose": ethicsFilePurpose,
        } });
      onSelect(manuscript.id);
    });
  }

  return <Modal title="Ethics supporting file" onClose={onClose} dismissible={!busy}>
    {error && <p className="notice warning" role="alert">{error}</p>}
    <div className="field">
      <label htmlFor={fileId}>Choose a supporting file</label>
      <input id={fileId} type="file" accept=".pdf,.docx,.txt" aria-describedby={fileId + "-help"}
        disabled={busy} onChange={(event) => setFile(event.currentTarget.files?.[0])} />
      <p id={fileId + "-help"}>Upload a redacted decision or permission letter. PDF, DOCX, or UTF-8 text up to 3 MB.</p>
    </div>
    <div><button className="button primary" type="button" onClick={upload} disabled={busy || !file}>
      {busy ? "Working…" : "Upload and attach"}</button></div>
    {loadError && <p className="notice warning" role="alert">{loadError}</p>}
    {!archive && !loadError && <p role="status">Loading saved files…</p>}
    {archive && archive.imports.length > 0 && <section className="import-archive">
      <h3>Saved supporting files</h3>
      <ul>{archive.imports.map((item) => <li key={item.id} className="guide-source">
        <a className="inline-link" href={ethicsFilePath(projectId, item.id)}>{item.file_name}</a>
        <button className="button secondary" type="button" disabled={busy} aria-label={"Attach " + item.file_name}
          onClick={() => onSelect(item.id)}>Attach</button>
      </li>)}</ul>
      {archive.next !== null && <button className="button secondary" type="button" disabled={busy} onClick={() => void run(async () => {
        const result = await requestJson<Archive>(path + "?kind=ethics&offset=" + archive.next, { signal: AbortSignal.timeout(15_000) });
        setArchive({ imports: [...archive.imports, ...result.imports], next: result.next });
      })}>Earlier files</button>}
    </section>}
  </Modal>;
}

export function EthicsFields({ projectId, ethics = blankMethodsEthics, disabled, onChange }: {
  projectId: string; ethics?: MethodsEthics; disabled: boolean; onChange: (ethics: MethodsEthics) => void;
}) {
  const prefix = useId();
  const [filePicker, setFilePicker] = useState(false);
  return <section className="panel detail-panel form-stack" aria-label="Ethics and permissions">
    <h2>Ethics and permissions</h2>
    <p>Record the status reported by your institution or permission holder. PenPal records the decision you enter.</p>
    <div className="field">
      <label htmlFor={prefix + "-approval"}>Approval status</label>
      <select id={prefix + "-approval"} value={ethics.approval} disabled={disabled} onChange={(event) => {
        const approval = approvalStates.find((value) => value === event.target.value);
        if (approval) onChange({ ...ethics, approval });
      }}>{approvalStates.map((value) => <option key={value} value={value}>{approvalLabels[value]}</option>)}</select>
    </div>
    <div className="field">
      <label htmlFor={prefix + "-decision"}>Decision, scope and reference</label>
      <textarea id={prefix + "-decision"} rows={3} maxLength={1500} value={ethics.decisionNote} disabled={disabled}
        onChange={(event) => onChange({ ...ethics, decisionNote: event.target.value })} />
    </div>
    <div className="form-stack">
      <div className="project-action-buttons">
        <button className="button secondary" type="button" disabled={disabled} onClick={() => setFilePicker(true)}>
          {ethics.attachmentId ? "Change supporting file" : "Attach supporting file (optional)"}</button>
        {ethics.attachmentId && <>
          <a className="inline-link" href={ethicsFilePath(projectId, ethics.attachmentId)}>Download supporting file</a>
          <button className="text-button inline-link" type="button" disabled={disabled}
            onClick={() => onChange({ ...ethics, attachmentId: null })}>Remove attachment from this plan</button>
        </>}
      </div>
      {ethics.attachmentId && <p className="profile-field-note">Saved revisions retain their supporting file.</p>}
    </div>
    <div className="methods-mapping">
      {ethicsTopics.map((topic) => {
        const id = prefix + "-" + topic;
        const item = ethics.checklist[topic];
        const { title, prompt } = ethicsGuidance[topic];
        return <fieldset className="panel profile-fields" key={topic}>
          <legend>{title}</legend>
          <p className="profile-field-note" id={id + "-prompt"}>{prompt}</p>
          <div className="field">
            <label htmlFor={id + "-state"}>{title} status</label>
            <select id={id + "-state"} disabled={disabled} value={item.state} onChange={(event) => {
              const state = checklistStates.find((value) => value === event.target.value);
              if (state) onChange({ ...ethics, checklist: { ...ethics.checklist, [topic]: { ...item, state } } });
            }}>{checklistStates.map((value) => <option key={value} value={value}>{checklistLabels[value]}</option>)}</select>
          </div>
          <div className="field">
            <label htmlFor={id + "-note"}>{title} notes</label>
            <textarea id={id + "-note"} aria-describedby={id + "-prompt"} rows={2} maxLength={1000}
              disabled={disabled} value={item.note} onChange={(event) => onChange({ ...ethics,
                checklist: { ...ethics.checklist, [topic]: { ...item, note: event.target.value } } })} />
          </div>
        </fieldset>;
      })}
    </div>
    <div className="field">
      <label htmlFor={prefix + "-limits"}>Study limitations</label>
      <textarea id={prefix + "-limits"} rows={3} maxLength={1800} value={ethics.limitations} disabled={disabled}
        onChange={(event) => onChange({ ...ethics, limitations: event.target.value })} />
    </div>
    {filePicker && <EthicsFilePicker projectId={projectId} onClose={() => setFilePicker(false)} onSelect={(attachmentId) => {
      onChange({ ...ethics, attachmentId });
      setFilePicker(false);
    }} />}
  </section>;
}

export function EthicsSnapshot({ projectId, ethics }: { projectId: string; ethics: MethodsEthics }) {
  return <section className="panel detail-panel form-stack">
    <h3>Ethics and permissions</h3>
    <p>Researcher-recorded status · {approvalLabels[ethics.approval]}</p>
    {ethics.decisionNote && <p className="preparation-text">{ethics.decisionNote}</p>}
    {ethics.attachmentId && <a className="inline-link" href={ethicsFilePath(projectId, ethics.attachmentId)}>Download supporting file</a>}
    <dl className="profile-snapshot">
      {ethicsTopics.map((topic) => <div key={topic}>
        <dt>{ethicsGuidance[topic].title}</dt><dd>{checklistLabels[ethics.checklist[topic].state]}
          {ethics.checklist[topic].note && <p className="preparation-text">{ethics.checklist[topic].note}</p>}</dd>
      </div>)}
      {ethics.limitations && <div><dt>Study limitations</dt><dd className="preparation-text">{ethics.limitations}</dd></div>}
    </dl>
  </section>;
}
