"use client";

import type { ModelQuote } from "@/lib/etta-allowance";
import { ReservationPreview, useEttaUsage } from "@/components/etta-usage";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { EttaAvatar, Modal } from "@/components/primitives";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { compareRevisionLines, type DraftRevision } from "@/lib/revision-model";
import { writingConsent, writingModeLabels, writingModes, suggestedText, type WritingMode, type WritingSourceLink,
  type WritingSpan, type WritingSuggestion } from "@/lib/writing-suggestions";
import type { WritingDisclosure } from "@/lib/writing-disclosure";
import { sourcePath } from "@/lib/workflow";

export type SelectedWriting = { original: string; section: string; span: WritingSpan; version: number; abstracts: WritingSourceLink[] };

function ContextPreview({ input }: { input: WritingDisclosure["input"] }) {
  const { context, sourceTitles, abstract } = input;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [input]);
  const fields: [string, string[]][] = context ? [
    ["Topic", [context.topic]], ["Study mode", [context.studyMode]], ["Data stage", [context.dataStage]],
    ["Section", [context.section]], ["Objectives", context.objectives], ["Key terms", context.terms],
    ["Document rules", context.documentRules], ["Cited titles", sourceTitles],
  ] : [];
  if (abstract) fields.push(["Abstract excerpt", [abstract]]);
  return <section className="writing-disclosure">
    <h3 tabIndex={-1} ref={heading}>Text for OpenAI</h3>
    <blockquote className="notice writing-selection">{input.selection}</blockquote>
    {fields.length ? <dl>{fields.map(([label, values]) => values.length > 0 && <div key={label}>
      <dt>{label}</dt>
      {values.map((value, index) => <dd key={index}>{value}</dd>)}
    </div>)}</dl> : <p>Only the selected passage will be shared.</p>}
    <p className="profile-field-note">Check for names and personal details before sending. You can change your choices above.</p>
  </section>;
}

function TextDifference({ original, proposal, label = "Etta’s suggestion" }: {
  original: string; proposal: string; label?: string;
}) {
  const before = original.trim().split(/(\s+)/);
  const after = proposal.split(/(\s+)/);
  const { removed, added } = compareRevisionLines(before, after);
  return <div className="writing-diff">
    <article className="panel detail-panel"><h3>Original</h3>
      <p>{before.map((word, index) => removed.has(index) ? <del key={index}>{word}</del> : word)}</p>
    </article>
    <article className="panel detail-panel"><h3>{label}</h3>
      <p>{after.map((word, index) => added.has(index) ? <ins key={index}>{word}</ins> : word)}</p>
    </article>
  </div>;
}

function SuggestionSources({ projectId, suggestion }: { projectId: string; suggestion: WritingSuggestion }) {
  if (!suggestion.sources.length) return null;
  return <section className="writing-source-links" aria-label="Cited sources">
    <h3>Cited sources</h3>
    <ul>{suggestion.sources.map((source) => <li key={source.id}>
      <Link className="inline-link" target="_blank" rel="noreferrer"
        href={sourcePath(projectId, source.id)}>{source.title}<span className="sr-only"> (opens in a new tab)</span></Link>
      {suggestion.evidence?.sourceId === source.id && <blockquote className="notice writing-selection">
        <strong>Saved abstract excerpt</strong><p>{suggestion.evidence.quote}</p>
      </blockquote>}
    </li>)}</ul>
  </section>;
}

function SuggestionDecision({ projectId, suggestion }: { projectId: string; suggestion: WritingSuggestion }) {
  const [open, setOpen] = useState(false);
  const applied = suggestion.status === "applied";
  const revision = suggestion.applied_version === null ? null : suggestion.applied_version + 1;
  if (applied && (suggestion.applied_text === null || revision === null)) {
    return <p>Applied · Saved wording or revision unavailable.</p>;
  }
  const edited = applied && suggestion.applied_text !== suggestion.proposal;
  const label = applied ? "Applied text" : "Rejected suggestion";
  const wording = applied ? suggestion.applied_text : suggestion.proposal;
  return <>
    <p className="profile-field-note">{applied
      ? <>{edited ? "Applied with edits" : "Applied as suggested"} in revision {revision}</>
      : "Rejected · No change to the manuscript"}</p>
    <p className="writing-selection">{wording}</p>
    <details className="provider-details" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Compare wording<span className="sr-only"> for {suggestion.section}, revision {suggestion.draft_version + 1}</span></summary>
      {open && <>
        {wording && <TextDifference original={suggestion.original} proposal={wording} label={label} />}
        {edited && <><h3>Etta’s original suggestion</h3><p className="writing-selection">{suggestion.proposal}</p></>}
        <p><strong>Etta’s explanation</strong> {suggestion.explanation}</p>
        <SuggestionSources projectId={projectId} suggestion={suggestion} />
      </>}
    </details>
  </>;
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
        <p className="profile-field-note">{writingModeLabels[suggestion.mode]} · Revision {suggestion.draft_version + 1}
          {suggestion.status === "staged" && (suggestion.draft_version === version ? " · Awaiting review" : " · Earlier revision")}
        </p>
        {suggestion.status === "staged" ? <>
          <p>{suggestion.proposal}</p>
          <button className="button secondary" type="button" onClick={() => onReview(suggestion)}>Review suggestion</button>
        </> : <SuggestionDecision projectId={projectId} suggestion={suggestion} />}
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
  const [includeContext, setIncludeContext] = useState(false);
  const [preview, setPreview] = useState<(WritingDisclosure & { quote: ModelQuote }) | null>(null);
  const blocked = preview?.quote.allowance?.blocked;
  const [consented, setConsented] = useState(false);
  const [suggestion, setSuggestion] = useState(initialSuggestion);
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [notice, setNotice] = useState("");
  const errorNotice = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (error) errorNotice.current?.focus(); }, [error]);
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
      if (failure instanceof ProjectRequestError && failure.status === 429) {
        setPreview(null);
        setConsented(false);
      }
      setError(failure instanceof Error ? failure.message : "The writing request could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  function resetConsent() {
    setPreview(null);
    setConsented(false);
    setNotice("");
    recordUsage(null);
    if (!stale) setError("");
  }

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || stale || !canApply) return;
    const options = { version: selected.version, span: selected.span, mode, includeContext, abstractSourceId: abstract || null };
    if (!preview || blocked) {
      void perform(async () => {
        recordUsage(null);
        const { disclosure, quote } = await act<{ disclosure: WritingDisclosure; quote: ModelQuote }>({ action: "preview", ...options });
        if (disclosure.input.selection !== selected.original.trim()) {
          setStale(true);
          throw new Error("The selection changed. Reopen the draft and choose the passage again.");
        }
        setConsented(false);
        setPreview({ ...disclosure, quote });
      });
      return;
    }
    if (!consented) return;
    const key = preview.fingerprint;
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const id = attempt.current.id;
    void perform(async () => {
      const result = await act<{ suggestion: WritingSuggestion | null }>({
        action: "generate", id, ...options, fingerprint: key, consent: writingConsent,
      });
      if (result.suggestion) setSuggestion(result.suggestion);
      else {
        attempt.current = null;
        setPreview(null);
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
    {error && <p ref={errorNotice} tabIndex={-1} className="notice warning" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!suggestion ? <form className="form-stack" onSubmit={generate}>
      {!preview && <blockquote className="notice writing-selection">{selected.original}</blockquote>}
      <div className="field">
        <label htmlFor={prefix + "-mode"}>Type of edit</label>
        <select id={prefix + "-mode"} value={mode} disabled={busy}
          onChange={(event) => {
            const changed = writingModes.find((value) => value === event.target.value);
            if (changed) { setMode(changed); resetConsent(); }
          }}>
          {writingModes.map((value) => <option key={value} value={value}>{writingModeLabels[value]}</option>)}
        </select>
      </div>
      {selected.abstracts.length > 0 && <div className="field">
        <label htmlFor={prefix + "-abstract"}>Include a cited abstract</label>
        <select id={prefix + "-abstract"} value={abstract} disabled={busy}
          onChange={(event) => { setAbstract(event.target.value); resetConsent(); }}>
          <option value="">No abstract</option>
          {selected.abstracts.map(({ id, title }) => <option value={id} key={id}>{title}</option>)}
        </select>
      </div>}
      <label className="check">
        <input type="checkbox" checked={includeContext} disabled={busy || stale}
          onChange={(event) => { setIncludeContext(event.target.checked); resetConsent(); }} />
        <span>Include profile details and cited titles</span>
      </label>
      {preview ? <>
        <ContextPreview key={preview.fingerprint} input={preview.input} />
        <ReservationPreview quote={preview.quote} />
        {!blocked && <label className="check">
          <input type="checkbox" checked={consented} disabled={busy || stale} onChange={(event) => setConsented(event.target.checked)} />
          <span>Send the text shown to OpenAI for this edit.</span>
        </label>}
      </> : <p className="profile-field-note">Review the text in PenPal before deciding whether to send it to OpenAI.</p>}
      <div className="dialog-actions">
        <button className="button secondary" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="button primary" type="submit" disabled={(preview !== null && !blocked && !consented) || busy || stale || !canApply}>
          {blocked ? busy ? "Checking allowance…" : "Check allowance again"
            : preview ? busy ? "Preparing suggestion…" : "Generate suggestion" : busy ? "Loading preview…" : "Review request"}
        </button>
      </div>
    </form> : <>
      <TextDifference original={suggestion.original} proposal={suggestion.proposal} />
      <p>{suggestion.explanation}</p>
      <SuggestionSources projectId={projectId} suggestion={suggestion} />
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
