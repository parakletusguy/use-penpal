"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import { blankMethodsQualitative, codeStateLabels, codeStates, maxCodeQuotes, maxProtocolSearches, maxQualitativeCodes,
  quoteKey, readQuoteSpan, starterCodes, type MethodsQualitative, type QualitativeCode, type QualitativePreviews,
  type QualitativeQuote } from "@/lib/methods-qualitative";
import { evidenceQuery, passagePath, projectPath, type EvidenceHit } from "@/lib/workflow";

const codeFields = [
  { key: "label", label: "Code label", limit: 180 }, { key: "definition", label: "Definition", limit: 700 },
  { key: "include", label: "When to apply", limit: 700 }, { key: "exclude", label: "When to leave out", limit: 700 },
  { key: "theme", label: "Proposed theme (optional)", limit: 180 },
] as const;
const protocolFields = [
  { key: "scope", label: "Scope and limits" }, { key: "include", label: "Inclusion criteria" },
  { key: "exclude", label: "Exclusion criteria" }, { key: "screening", label: "Screening procedure" },
] as const;

function PassageChoice({ hit, disabled, onChoose }: { hit: EvidenceHit; disabled: boolean;
  onChoose: (hit: EvidenceHit, start: number, end: number) => void;
}) {
  const textareaId = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  return <article className="panel detail-panel form-stack">
    <div><h3>{hit.title}</h3><p>{hit.locator} · Passage {hit.passage_no}</p></div>
    <div className="field">
      <label htmlFor={textareaId}>Passage text</label>
      <textarea id={textareaId} ref={ref} value={hit.body} readOnly rows={5} />
    </div>
    <div className="project-action-buttons">
      <button className="button secondary" type="button" disabled={disabled}
        onClick={() => onChoose(hit, 0, hit.body.length)}>Quote entire passage</button>
      <button className="button secondary" type="button" disabled={disabled} onClick={() => {
        const field = ref.current;
        if (field) onChoose(hit, field.selectionStart, field.selectionEnd);
      }}>Quote selected text</button>
    </div>
  </article>;
}

function QuotationPicker({ projectId, existing, onClose, onChoose }: { projectId: string; existing: QualitativeQuote[];
  onClose: () => void; onChoose: (quote: QualitativeQuote, preview: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<EvidenceHit[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function search() {
    const input = evidenceQuery.safeParse(query);
    if (!input.success || busy) return;
    setBusy(true);
    setError("");
    setResults(undefined);
    try {
      const response = await requestJson<{ results: EvidenceHit[] }>("/api/projects/" + projectId + "/evidence", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: input.data, includeMeaning: false }), signal: AbortSignal.timeout(15_000),
      });
      setResults(response.results);
    } catch (fault) { setError(fault instanceof Error ? fault.message : "The passages could not be searched."); }
    finally { setBusy(false); }
  }
  async function choose({ source_id, text_id, passage_no, body }: EvidenceHit, start: number, end: number) {
    if (busy) return;
    const selected = readQuoteSpan(body, start, end);
    if (!selected) { setError("Select complete characters from the passage or quote the entire passage."); return; }
    setBusy(true);
    setError("");
    try {
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(selected));
      const digest = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const quote = { source_id, text_id, passage_no, start, end, digest };
      if (existing.some((item) => quoteKey(item) === quoteKey(quote))) { setError("This quotation is already attached."); return; }
      onChoose(quote, selected);
    } catch { setError("The quotation could not be attached. Try again."); }
    finally { setBusy(false); }
  }
  return <Modal title="Choose a quotation" onClose={onClose} dismissible={!busy}>
    <p>Search attached source text or a de-identified transcript you have permission to use.</p>
    <label className="field">Search attached text
      <input value={query} onChange={(event) => setQuery(event.target.value)} maxLength={220} type="search" disabled={busy}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void search(); } }} />
    </label>
    <div><button className="button secondary" type="button" disabled={busy || !evidenceQuery.safeParse(query).success}
      onClick={() => void search()}>{busy ? "Working…" : "Search passages"}</button></div>
    <Link className="inline-link" href={projectPath(projectId, "literature")} target="_blank">Open Literature in a new tab</Link>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {results?.length === 0 && <p role="status">No passages matched. Attach text in Literature or try another keyword.</p>}
    {results?.map((hit) => <PassageChoice key={hit.text_id + ":" + hit.passage_no} hit={hit} disabled={busy}
      onChoose={(entry, start, end) => void choose(entry, start, end)} />)}
  </Modal>;
}

function Quotation({ projectId, quote, text }: { projectId: string; quote: QualitativeQuote; text?: string }) {
  return <div className="form-stack">
    {text ? <blockquote className="preparation-text">{text}</blockquote> : <p>Saved quotation unavailable.</p>}
    {text && <Link className="inline-link" href={passagePath(projectId, quote)} target="_blank" rel="noreferrer">
      Open source passage {quote.passage_no} in a new tab</Link>}
  </div>;
}

export function QualitativeFields({ projectId, plan = blankMethodsQualitative, previews, disabled, onChange, onQuote }: {
  projectId: string; plan?: MethodsQualitative; previews: QualitativePreviews; disabled: boolean;
  onChange: (plan: MethodsQualitative) => void; onQuote: (key: string, text: string) => void;
}) {
  const prefix = useId();
  const [picker, setPicker] = useState<string>();
  const pickedCode = plan.codes.find(({ id }) => id === picker);
  function editCode(id: string, update: Partial<QualitativeCode>) {
    onChange({ ...plan, codes: plan.codes.map((code) => code.id === id ? { ...code, ...update } : code) });
  }
  function addCode(starter?: typeof starterCodes[number]) {
    const code: QualitativeCode = { id: crypto.randomUUID(), label: "", definition: "", include: "", exclude: "", theme: "",
      state: "suggested", quotes: [], ...starter };
    onChange({ ...plan, codes: [...plan.codes, code] });
  }
  function editSearch(id: string, update: Partial<MethodsQualitative["protocol"]["searches"][number]>) {
    onChange({ ...plan, protocol: { ...plan.protocol,
      searches: plan.protocol.searches.map((search) => search.id === id ? { ...search, ...update } : search) } });
  }
  return <>
    <section className="panel detail-panel form-stack" aria-label="Qualitative coding framework">
      <h2>Qualitative coding framework</h2>
      <Link className="inline-link" href="#research-instruments">Draft or open an interview guide</Link>
      <label className="field">Coding approach
        <textarea rows={3} maxLength={1600} value={plan.approach} disabled={disabled}
          onChange={(event) => onChange({ ...plan, approach: event.target.value })} />
      </label>
      <label className="field">How you will review coding decisions
        <textarea rows={3} maxLength={1600} value={plan.review} disabled={disabled}
          onChange={(event) => onChange({ ...plan, review: event.target.value })} />
      </label>
      <details className="export-details">
        <summary>Starter code suggestions</summary>
        <ul className="project-result-list">{starterCodes.map((starter) => <li key={starter.label}>
          <p><strong>{starter.label}</strong> · {starter.definition}</p>
          <button className="button secondary" type="button" disabled={disabled || plan.codes.length >= maxQualitativeCodes ||
            plan.codes.some(({ label }) => label === starter.label)} onClick={() => addCode(starter)}>Add {starter.label} as a suggestion</button>
        </li>)}</ul>
      </details>
      {plan.codes.map((code, index) => <fieldset className="panel profile-fields" key={code.id}>
        <legend>{code.label.trim() || "Code " + (index + 1)}</legend>
        <p className="profile-field-note">{codeStateLabels[code.state]}</p>
        <div className="methods-mapping">{codeFields.map(({ key, label, limit }) => <label className="field" key={key}>{label}
          {limit === 180 ? <input value={code[key]} maxLength={limit} disabled={disabled}
            onChange={(event) => editCode(code.id, { [key]: event.target.value })} />
            : <textarea rows={2} value={code[key]} maxLength={limit} disabled={disabled}
              onChange={(event) => editCode(code.id, { [key]: event.target.value })} />}
        </label>)}</div>
        <label className="field">Code review status
          <select value={code.state} disabled={disabled} onChange={(event) => {
            const state = codeStates.find((value) => value === event.target.value);
            if (state) editCode(code.id, { state });
          }}>{codeStates.map((state) => <option key={state} value={state}>{codeStateLabels[state]}</option>)}</select>
        </label>
        {code.quotes.map((quote, position) => <div className="panel detail-panel form-stack" key={quoteKey(quote)}>
          <Quotation projectId={projectId} quote={quote} text={previews[quoteKey(quote)]} />
          <div><button className="text-button inline-link" type="button" disabled={disabled}
            onClick={() => editCode(code.id, { quotes: code.quotes.filter((_, index) => index !== position) })}>Remove quotation</button></div>
        </div>)}
        <div className="project-action-buttons">
          <button className="button secondary" type="button" disabled={disabled || code.quotes.length >= maxCodeQuotes}
            onClick={() => setPicker(code.id)}>Attach quotation</button>
          <button className="text-button inline-link" type="button" disabled={disabled}
            onClick={() => onChange({ ...plan, codes: plan.codes.filter(({ id }) => id !== code.id) })}>Remove code</button>
        </div>
      </fieldset>)}
      <div><button className="button secondary" type="button" disabled={disabled || plan.codes.length >= maxQualitativeCodes}
        onClick={() => addCode()}>Add code</button></div>
    </section>
    <section className="panel detail-panel form-stack" aria-labelledby={prefix + "-protocol"}>
      <h2 id={prefix + "-protocol"}>Literature search protocol</h2>
      <div className="methods-mapping">{protocolFields.map(({ key, label }) => <label className="field" key={key}>{label}
        <textarea rows={3} maxLength={1200} value={plan.protocol[key]} disabled={disabled}
          onChange={(event) => onChange({ ...plan, protocol: { ...plan.protocol, [key]: event.target.value } })} />
      </label>)}</div>
      {plan.protocol.searches.map((search, index) => <fieldset className="panel profile-fields" key={search.id}>
        <legend>Search {index + 1}</legend>
        <label className="field">Database or library<input value={search.database} maxLength={180} disabled={disabled}
          onChange={(event) => editSearch(search.id, { database: event.target.value })} /></label>
        <label className="field">Exact search expression<textarea value={search.expression} maxLength={1200} rows={3} disabled={disabled}
          onChange={(event) => editSearch(search.id, { expression: event.target.value })} /></label>
        <label className="field">Date searched (optional)<input type="date" value={search.searchedOn} disabled={disabled}
          onChange={(event) => editSearch(search.id, { searchedOn: event.target.value })} /></label>
        <div><button type="button" className="text-button inline-link" disabled={disabled} onClick={() =>
          onChange({ ...plan, protocol: { ...plan.protocol, searches: plan.protocol.searches.filter(({ id }) => id !== search.id) } })}>Remove search</button></div>
      </fieldset>)}
      <div><button type="button" className="button secondary" disabled={disabled || plan.protocol.searches.length >= maxProtocolSearches}
        onClick={() => onChange({ ...plan, protocol: { ...plan.protocol,
          searches: [...plan.protocol.searches, { id: crypto.randomUUID(), database: "", expression: "", searchedOn: "" }] } })}>Add protocol search</button></div>
    </section>
    {pickedCode && <QuotationPicker projectId={projectId} existing={pickedCode.quotes} onClose={() => setPicker(undefined)}
      onChoose={(quote, preview) => {
        onQuote(quoteKey(quote), preview);
        editCode(pickedCode.id, { quotes: [...pickedCode.quotes, quote] });
        setPicker(undefined);
      }} />}
  </>;
}

export function QualitativeSnapshot({ projectId, plan, previews }: {
  projectId: string; plan: MethodsQualitative; previews: QualitativePreviews;
}) {
  return <section className="panel detail-panel form-stack">
    <h3>Qualitative planning</h3>
    {plan.approach && <p className="preparation-text">{plan.approach}</p>}
    {plan.review && <p className="preparation-text">{plan.review}</p>}
    {plan.codes.map((code) => <article className="panel detail-panel form-stack" key={code.id}>
      <h4>{code.label || "Unnamed code"} · {codeStateLabels[code.state]}</h4>
      <dl className="profile-snapshot">{codeFields.slice(1).map(({ key, label }) => code[key] &&
        <div key={key}><dt>{label}</dt><dd className="preparation-text">{code[key]}</dd></div>)}</dl>
      {code.quotes.map((quote) => <Quotation projectId={projectId} quote={quote} key={quoteKey(quote)} text={previews[quoteKey(quote)]} />)}
    </article>)}
    <h4>Literature search protocol</h4>
    <dl className="profile-snapshot">{protocolFields.map(({ key, label }) => plan.protocol[key] &&
      <div key={key}><dt>{label}</dt><dd className="preparation-text">{plan.protocol[key]}</dd></div>)}</dl>
    {plan.protocol.searches.map((search) => <article className="panel detail-panel form-stack" key={search.id}>
      <h4>{search.database || "Database unrecorded"}</h4>
      {search.searchedOn && <time dateTime={search.searchedOn}>{search.searchedOn}</time>}
      <p className="preparation-text">{search.expression}</p>
    </article>)}
  </section>;
}
