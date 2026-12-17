"use client";

import { useEttaUsage } from "@/components/etta-usage";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { EttaAvatar, Modal } from "@/components/primitives";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { compareRevisionLines, type DraftRevision } from "@/lib/revision-model";
import { writingConsent, writingModeLabels, writingModes, suggestedText, type WritingMode, type WritingSourceLink,
  type WritingSpan, type WritingSuggestion } from "@/lib/writing-suggestions";
import { sourcePath } from "@/lib/workflow";

export type SelectedWriting = { original: string; section: string; span: WritingSpan; version: number; abstracts: WritingSourceLink[] };

function TextDifference({ original, proposal }: { original: string; proposal: string }) {
  const before = original.trim().split(/(\s+)/);
  const after = proposal.split(/(\s+)/);
  const { removed, added } = compareRevisionLines(before, after);
  return <div className="writing-diff">
    <article className="panel detail-panel"><h3>Original</h3>
      <p>{before.map((word, index) => removed.has(index) ? <del key={index}>{word}</del> : word)}</p>
    </article>
    <article className="panel detail-panel"><h3>Etta’s suggestion</h3>
      <p>{after.map((word, index) => added.has(index) ? <ins key={index}>{word}</ins> : word)}</p>
    </article>
  </div>;
}

export function WritingSuggestionsList({ projectId, version, onClose, onReview }: {
  projectId: string; version: number; onClose: () => void; onReview: (suggestion: WritingSuggestion) => void;
}) {
  const [suggestions, setSuggestions] = useState<WritingSuggestion[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void requestJson<{ suggestions: WritingSuggestion[] }>("/api/projects/" + projectId + "/suggestions", {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then((result) => { if (!controller.signal.aborted) setSuggestions(result.suggestions); })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Suggestions could not be opened.");
      });
    return () => controller.abort();
  }, [projectId]);
  return <Modal title="Recent writing suggestions" onClose={onClose}>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {!suggestions && !error && <p role="status">Loading suggestions…</p>}
    {suggestions?.length === 0 && <p>No writing suggestions yet.</p>}
    {suggestions && suggestions.length > 0 && <ul className="project-result-list">
      {suggestions.map((suggestion) => <li className="panel detail-panel" key={suggestion.id}>
        <h3>{suggestion.section}</h3>
        <p className="profile-field-note">{writingModeLabels[suggestion.mode]} · Revision {suggestion.draft_version + 1} · {
          suggestion.status === "staged" ? suggestion.draft_version === version ? "Awaiting review" : "Earlier revision"
            : suggestion.status === "applied" ? "Applied" : "Rejected"
        }</p>
        <p>{suggestion.proposal}</p>
        {suggestion.status === "staged" && <button className="button secondary" type="button"
          onClick={() => onReview(suggestion)}>Review suggestion</button>}
      </li>)}
    </ul>}
  </Modal>;
}

export function WritingSuggestionDialog({ projectId, selected, canApply, initialSuggestion, onClose, onApply, onReject }: {
  projectId: string; selected: SelectedWriting; canApply: boolean; onClose: () => void;
  initialSuggestion?: WritingSuggestion;
  onApply: (revision: DraftRevision, edited: boolean) => void; onReject: () => void;
}) {
  const path = "/api/projects/" + projectId + "/suggestions";
  const prefix = useId();
  const [mode, setMode] = useState<WritingMode>("clarity");
  const [abstract, setAbstract] = useState("");
  const [consented, setConsented] = useState(false);
  const [suggestion, setSuggestion] = useState(initialSuggestion);
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState("");
  const [usage, recordUsage] = useEttaUsage();
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const unchanged = suggestion && edited?.trim() === suggestion.original.trim();

  async function act<T>(body: object) {
    return requestJson<T>(path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(25_000), body: JSON.stringify(body),
    }, "action" in body && body.action === "generate" ? recordUsage : undefined);
  }

  async function perform(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try { await task(); }
    catch (failure) {
      if (failure instanceof ProjectRequestError && failure.status === 409) setStale(true);
      setError(failure instanceof Error ? failure.message : "The writing request could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!consented || stale || !canApply) return;
    const key = mode + ":" + abstract;
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const id = attempt.current.id;
    void perform(async () => {
      const result = await act<{ suggestion: WritingSuggestion | null }>({
        action: "generate", id, version: selected.version, span: selected.span, mode,
        abstractSourceId: abstract || null, consent: writingConsent,
      });
      if (result.suggestion) setSuggestion(result.suggestion);
      else {
        attempt.current = null;
        setConsented(false);
        setNotice("Etta did not suggest a change. You can choose a different type of edit.");
      }
    });
  }

  function apply(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!suggestion || stale || !canApply) return;
    const changed = edited === null ? null : suggestedText.safeParse(edited);
    if (changed && (!changed.success || unchanged)) {
      setError("Enter a single paragraph that changes the original.");
      return;
    }
    const replacement = changed?.data ?? null;
    void perform(async () => {
      const result = await act<{ revision: DraftRevision }>({ action: "apply", id: suggestion.id, replacement });
      onApply(result.revision, replacement !== null && replacement !== suggestion.proposal);
    });
  }

  return <Modal title={<><EttaAvatar size={32} />{suggestion ? "Review suggested edit" : "Ask Etta to edit"}</>}
    onClose={onClose} dismissible={!busy}>
    {usage}
    <p className="profile-field-note">{selected.section} · Revision {selected.version + 1}</p>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!suggestion ? <form className="form-stack" onSubmit={generate}>
      <blockquote className="notice writing-selection">{selected.original}</blockquote>
      <div className="field">
        <label htmlFor={prefix + "-mode"}>Type of edit</label>
        <select id={prefix + "-mode"} value={mode} disabled={busy}
          onChange={(event) => {
            const changed = writingModes.find((value) => value === event.target.value);
            if (changed) { setMode(changed); setConsented(false); }
          }}>
          {writingModes.map((value) => <option key={value} value={value}>{writingModeLabels[value]}</option>)}
        </select>
      </div>
      {selected.abstracts.length > 0 && <div className="field">
        <label htmlFor={prefix + "-abstract"}>Include a cited abstract</label>
        <select id={prefix + "-abstract"} value={abstract} disabled={busy}
          onChange={(event) => { setAbstract(event.target.value); setConsented(false); }}>
          <option value="">No abstract</option>
          {selected.abstracts.map(({ id, title }) => <option value={id} key={id}>{title}</option>)}
        </select>
      </div>}
      <label className="check-row">
        <input type="checkbox" checked={consented} disabled={busy} onChange={(event) => setConsented(event.target.checked)} />
        <span>Send the selected text, relevant research profile fields, and cited source titles to OpenAI for this request.
          {abstract ? " Include an excerpt from the chosen abstract." : ""}</span>
      </label>
      <div className="dialog-actions">
        <button className="button secondary" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="button primary" type="submit" disabled={!consented || busy || stale || !canApply}>
          {busy ? "Preparing suggestion…" : "Generate suggestion"}
        </button>
      </div>
    </form> : <>
      <TextDifference original={suggestion.original} proposal={suggestion.proposal} />
      <p>{suggestion.explanation}</p>
      {suggestion.sources.length > 0 && <section className="writing-source-links" aria-label="Cited sources">
        <h3>Cited sources</h3>
        <ul>{suggestion.sources.map((source) => <li key={source.id}>
          <Link className="inline-link" target="_blank" rel="noreferrer"
            href={sourcePath(projectId, source.id)}>{source.title}<span className="sr-only"> (opens in a new tab)</span></Link>
          {suggestion.evidence?.sourceId === source.id && <blockquote className="notice writing-selection">
            <strong>Saved abstract excerpt</strong><p>{suggestion.evidence.quote}</p>
          </blockquote>}
        </li>)}</ul>
      </section>}
      {!canApply && <p className="notice warning" role="status">This selection belongs to an earlier saved revision.</p>}
      {edited !== null && <form className="form-stack" onSubmit={apply}>
        <div className="field">
          <label htmlFor={prefix + "-edited"}>Your edit</label>
          <textarea id={prefix + "-edited"} rows={4} value={edited} maxLength={1200} required disabled={busy || stale}
            onChange={(event) => setEdited(event.target.value)} />
        </div>
        <div><button className="button primary" type="submit" disabled={busy || stale || !canApply || unchanged}>Apply edited text</button></div>
      </form>}
      <div className="dialog-actions">
        <button className="button secondary" type="button" disabled={busy} onClick={() => {
          void perform(async () => { await act({ action: "reject", id: suggestion.id }); onReject(); });
        }}>Reject suggestion</button>
        {edited === null ? <>
          <button className="button secondary" type="button" disabled={busy || stale || !canApply}
            onClick={() => setEdited(suggestion.proposal)}>Edit suggestion</button>
          <button className="button primary" type="button" disabled={busy || stale || !canApply}
            onClick={() => apply()}>Apply suggestion</button>
        </> : <button className="button secondary" type="button" disabled={busy}
          onClick={() => { setEdited(null); setError(""); }}>Discard edits to suggestion</button>}
      </div>
    </>}
  </Modal>;
}
