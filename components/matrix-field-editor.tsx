"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { matrixLabels, matrixStatusLabels, matrixStatuses, type MatrixEdit, type MatrixEntry, type MatrixField,
  type MatrixStatus } from "@/lib/matrix-fields";
import type { EvidenceResult } from "@/lib/workflow";
import { Modal } from "@/components/primitives";

export function MatrixFieldEditor({ path, source, field, initial, onClose, onSaved, onLoad }: {
  path: string;
  source: { id: string; title: string };
  field: MatrixField;
  initial?: MatrixEntry;
  onClose: () => void;
  onSaved: (entry: MatrixEntry) => void;
  onLoad: () => Promise<MatrixEntry | undefined>;
}) {
  const formId = useId();
  const [status, setStatus] = useState<MatrixStatus>(initial?.status ?? "recorded");
  const [detail, setDetail] = useState(initial?.detail ?? "");
  const [passage, setPassage] = useState<MatrixEdit["passage"]>(
    initial?.text_id && initial.passage_no ? { text_id: initial.text_id, passage_no: initial.passage_no } : null,
  );
  const [loc, setLoc] = useState("");
  const [version, setVersion] = useState(initial?.version ?? 0);
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<MatrixEntry | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [lookupError, setLookupError] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<EvidenceResult[] | null>(null);
  const [pending, setPending] = useState<"save" | "find" | "load" | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>, operation: "save" | "find") {
    event.preventDefault();
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(operation);
    if (operation === "save") setError("");
    else setLookupError("");
    try {
      const input = operation === "find" ? { action: "find-passage", query } : {
        action: "save-field", field, version, status,
        detail: status === "recorded" ? detail.trim() : null,
        passage: status === "recorded" ? passage : null,
      };
      const result = await requestJson<{ field?: MatrixEntry; passages?: EvidenceResult[] }>(path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, sourceId: source.id }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result.field) onSaved(result.field);
      if (result.passages) setHits(result.passages);
    } catch (failure) {
      if (controller.signal.aborted) return;
      const message = failure instanceof Error ? failure.message : "Try again.";
      if (operation === "save") {
        setError(message);
        if (failure instanceof ProjectRequestError && failure.status === 409) {
          setLatest(undefined);
          setConflict(true);
        }
      } else setLookupError(message);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(null);
    }
  }

  async function loadLatest() {
    setPending("load");
    setError("");
    try { setLatest(await onLoad() ?? null); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not load the saved version."); }
    finally { setPending(null); }
  }

  return <Modal title={"Edit " + matrixLabels[field].toLowerCase()} onClose={onClose}>
    <p>{source.title}</p>
    <form className="form-stack matrix-edit-form" id={formId} onSubmit={(event) => void submit(event, "save")}>
      <div className="field">
        <label htmlFor={formId + "-status"}>Status</label>
        <select id={formId + "-status"} value={status} onChange={(event) => setStatus(event.target.value as MatrixStatus)} disabled={Boolean(pending)}>
          {matrixStatuses.map((option) => <option key={option} value={option}>{matrixStatusLabels[option]}</option>)}
        </select>
      </div>
      {status === "recorded" && <div className="field">
        <label htmlFor={formId + "-detail"}>{matrixLabels[field]}</label>
        <textarea id={formId + "-detail"} value={detail} rows={4} required maxLength={1200} disabled={Boolean(pending)}
          onChange={(event) => setDetail(event.target.value)} />
      </div>}
    </form>
    {status === "recorded" && <section className="matrix-evidence-picker" aria-label="Link evidence">
      <h3>Link evidence</h3>
      {passage && <p className="notice">
        {loc ? loc + " · " : ""}Passage {passage.passage_no} selected{" "}
        <button type="button" className="text-button inline-link" disabled={Boolean(pending)}
          onClick={() => { setPassage(null); setLoc(""); }}>Remove link</button>
      </p>}
      <form className="search-form" onSubmit={(event) => void submit(event, "find")}>
        <label className="field"><span>Search text in this source</span>
          <input type="search" value={query} minLength={2} maxLength={220} required
            onChange={(event) => setQuery(event.target.value)} />
        </label>
        <button className="button secondary" disabled={Boolean(pending)} type="submit">
          {pending === "find" ? "Finding…" : "Find passage"}
        </button>
      </form>
      {lookupError && <p className="notice warning" role="alert">{lookupError}</p>}
      {hits?.length === 0 && <p role="status">No matching passages in this source.</p>}
      {hits && hits.length > 0 && <ul className="evidence-results">
        {hits.map((hit) => <li key={hit.text_id + ":" + hit.passage_no} className="panel detail-panel">
          <p>{hit.locator} · Passage {hit.passage_no} · {hit.kind === "full-text" ? "Full text supplied" : "Excerpt supplied"}</p>
          <blockquote className="supplied-text-body">{hit.body}</blockquote>
          <button type="button" className="button secondary" disabled={Boolean(pending)} onClick={() => {
            setPassage({ text_id: hit.text_id, passage_no: hit.passage_no });
            setLoc(hit.locator);
            setHits(null);
          }}>Link passage {hit.passage_no}</button>
        </li>)}
      </ul>}
    </section>}
    {error && <p className="notice warning" role="alert">{error}</p>}
    {conflict && <section className="notice warning" aria-label="Saved version">
      {latest === undefined
        ? <button type="button" className="button secondary" disabled={Boolean(pending)}
          onClick={() => void loadLatest()}>Load saved version</button>
        : <>
          <p><strong>Saved version</strong></p>
          <p>{latest?.detail ?? matrixStatusLabels[latest?.status ?? "not-reviewed"]}</p>
          <button type="button" className="button secondary" onClick={() => {
            setVersion(latest?.version ?? 0); setConflict(false); setError("");
          }}>Keep editing my version</button>
        </>}
    </section>}
    <div className="dialog-actions">
      <button type="button" className="button secondary" onClick={onClose}>Cancel</button>
      <button type="submit" form={formId} className="button primary" disabled={Boolean(pending) || conflict}>
        {pending === "save" ? "Saving…" : "Save field"}
      </button>
    </div>
  </Modal>;
}
