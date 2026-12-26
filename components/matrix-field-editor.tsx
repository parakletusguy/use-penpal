"use client";

import { useEttaUsage } from "@/components/etta-usage";

import { useEffect, useId, useRef, useState } from "react";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { matrixExtractionConsent, matrixExtractionLimit, matrixLabels, matrixStatusLabels, matrixStatuses,
  type MatrixEdit, type MatrixEntry, type MatrixField, type MatrixStatus, type MatrixSuggestionResponse } from "@/lib/matrix-fields";
import type { EvidenceResult } from "@/lib/workflow";
import { Modal } from "@/components/primitives";

export function MatrixFieldEditor({ path, source, field, initial, suggestionsAvailable, onClose, onSaved, onLoad }: {
  path: string;
  source: { id: string; title: string };
  field: MatrixField;
  initial?: MatrixEntry;
  suggestionsAvailable: boolean;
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
  const [loc, setLoc] = useState(initial?.locator ?? "");
  const [version, setVersion] = useState(initial?.version ?? 0);
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<MatrixEntry | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [lookupError, setLookupError] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<EvidenceResult[] | null>(null);
  const [pending, setPending] = useState<"save" | "find" | "suggest" | "load" | null>(null);
  const [suggestion, setSuggestion] = useState<MatrixSuggestionResponse | null>(null);
  const [usage, recordUsage] = useEttaUsage();
  const [suggestionError, setSuggestionError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function submit(operation: "save" | "find" | "suggest") {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(operation);
    if (operation === "save") setError("");
    else if (operation === "find") { setLookupError(""); setHits(null); }
    else { setSuggestionError(""); setSuggestion(null); }
    try {
      const input = operation === "find" ? { action: "find-passage", query }
        : operation === "suggest" ? { action: "suggest-field", field, consent: matrixExtractionConsent }
        : {
        action: "save-field", field, version, status,
        detail: status === "recorded" ? detail.trim() : null,
        passage: status === "recorded" ? passage : null,
      };
      const result = await requestJson<{ field: MatrixEntry } | { passages: EvidenceResult[] } | MatrixSuggestionResponse>(path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, sourceId: source.id }), signal: controller.signal,
      }, operation === "suggest" ? recordUsage : undefined);
      if (controller.signal.aborted) return;
      if ("field" in result) onSaved(result.field);
      else if ("passages" in result) setHits(result.passages);
      else setSuggestion(result);
    } catch (failure) {
      if (controller.signal.aborted) return;
      const message = failure instanceof Error ? failure.message : "Try again.";
      if (operation === "save") {
        setError(message);
        if (failure instanceof ProjectRequestError && failure.status === 409) {
          setLatest(undefined);
          setConflict(true);
        }
      } else if (operation === "find") setLookupError(message);
      else setSuggestionError(message);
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
    <form className="form-stack matrix-edit-form" id={formId} onSubmit={(event) => {
      event.preventDefault(); void submit("save");
    }}>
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
    {status === "recorded" && suggestionsAvailable && <section className="matrix-evidence-picker" aria-label="Etta excerpt suggestions">
      <h3>Ask Etta for an excerpt</h3>
      <p>Send up to {matrixExtractionLimit} passages from this saved source to OpenAI to find an excerpt for this field.</p>
      <button type="button" className="button secondary" disabled={Boolean(pending)} onClick={() => void submit("suggest")}>
        {pending === "suggest" ? "Finding an excerpt…" : "Send passages and suggest"}
      </button>
      {usage}
      {suggestionError && <p className="notice warning" role="alert">{suggestionError}</p>}
      {suggestion?.suggestion ? <div className="panel detail-panel matrix-suggestion">
        <h4>Suggested excerpt</h4>
        <p>{suggestion.suggestion.locator} · Passage {suggestion.suggestion.passage_no} · {
          suggestion.suggestion.kind === "full-text" ? "Full text supplied" : "Excerpt supplied"}</p>
        <blockquote className="supplied-text-body">{suggestion.suggestion.excerpt}</blockquote>
        <button className="button secondary" type="button" disabled={Boolean(pending)} onClick={() => {
          const selected = suggestion.suggestion;
          if (!selected) return;
          setDetail(selected.excerpt);
          setPassage({ text_id: selected.text_id, passage_no: selected.passage_no });
          setLoc(selected.locator);
          setSuggestion(null);
        }}>{detail.trim() ? "Replace draft with excerpt" : "Use excerpt"}</button>
      </div> : suggestion && <p className="notice" role="status">{suggestion.passagesReviewed
        ? `Etta found no excerpt in the ${suggestion.passagesReviewed} passages reviewed. You can check the source or enter a detail yourself.`
        : "Attach source text before asking Etta for an excerpt."}</p>}
    </section>}
    {status === "recorded" && <section className="matrix-evidence-picker" aria-label="Link evidence">
      <h3>Link evidence</h3>
      {passage && <p className="notice">
        {loc ? loc + " · " : ""}Passage {passage.passage_no} selected{" "}
        <button type="button" className="text-button inline-link" disabled={Boolean(pending)}
          onClick={() => { setPassage(null); setLoc(""); }}>Remove link</button>
      </p>}
      <form className="search-form" onSubmit={(event) => { event.preventDefault(); void submit("find"); }}>
        <label className="field"><span>Search text in this source</span>
          <input type="search" value={query} minLength={2} maxLength={220} required
            onChange={(event) => {
              if (pending === "find") {
                active.current?.abort();
                active.current = null;
                setPending(null);
              }
              setQuery(event.target.value);
              setHits(null);
              setLookupError("");
            }} />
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
          }}>Link passage {hit.passage_no}<span className="sr-only"> from {hit.locator}</span></button>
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
          {latest?.passage_no && <p>{latest.locator && latest.locator + " · "}Passage {latest.passage_no}</p>}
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
