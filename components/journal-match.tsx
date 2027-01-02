"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { EttaAvatar } from "@/components/primitives";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { journalProviderNames, journalProviders, journalScopeEvidence, manuscriptTypes,
  type JournalEvidence, type JournalMatch, type JournalResponse, type JournalSearchInput } from "@/lib/journal-match";
import { exportFailure } from "@/lib/export-settings";
import type { ManuscriptExportPreview } from "@/lib/manuscript-export";
import { citationStyleLabels, projectPath } from "@/lib/workflow";

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const statuses = { searched: "Searched", partial: "Partial coverage", unavailable: "Unavailable" };
const unknown = "Unknown in available records";

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <a className="inline-link" href={href} target="_blank" rel="noopener noreferrer">{children}<span className="sr-only"> (opens a new tab)</span></a>;
}

function EvidenceLink({ evidence, publisherUrl }: { evidence: JournalEvidence; publisherUrl?: string }) {
  return <span className="journal-evidence-links"><ExternalLink href={evidence.url}>{journalProviderNames[evidence.provider]} record</ExternalLink>
    {publisherUrl && publisherUrl !== evidence.url && <> · <ExternalLink href={publisherUrl}>Publisher policy</ExternalLink></>}</span>;
}

function ScopeFit({ match }: { match: JournalMatch }) {
  const { url, label } = journalScopeEvidence(match);
  return <>{match.score.scope}/50 · Matched {match.score.matchedTerms.join(", ")} in <ExternalLink href={url}>{label}</ExternalLink>.
    {!match.score.scopeExample && match.scope?.publisherUrl && match.scope.publisherUrl !== url &&
      <> <ExternalLink href={match.scope.publisherUrl}>Publisher scope</ExternalLink></>}</>;
}

function feeLabel(fee: NonNullable<JournalMatch["fees"]>["value"]) {
  if (fee.conflict) return "Author fees are unclear. The records disagree or list an unreadable price. Confirm charges with the publisher.";
  if (fee.apc === false && fee.otherCharges === false) return "No APC or other author charges reported";
  const apc = fee.apc === false ? "No APC reported" : fee.apc === true ? fee.prices.length
    ? "Maximum APC recorded: " + fee.prices.map(({ amount, currency }) => `${amount.toLocaleString("en")} ${currency}`).join(" / ")
    : "APC reported · Amount unknown" : "APC unknown";
  const other = fee.otherCharges === true ? "Other charges reported" : fee.otherCharges === false ? "No other charges reported" : "Other charges unknown";
  return `${apc} · ${other}`;
}

function FeeDetails({ fees }: { fees: JournalMatch["fees"] }) {
  if (!fees) return unknown;
  const { otherChargesUrl, additionalPolicies } = fees.value;
  return <>{feeLabel(fees.value)}<EvidenceLink {...fees} />
    {otherChargesUrl && otherChargesUrl !== fees.publisherUrl &&
      <ExternalLink href={otherChargesUrl}>Other author charges</ExternalLink>}
    {additionalPolicies?.map((url, index) => <span key={url} className="journal-evidence-links">
      <ExternalLink href={url}>Publisher fee policy {index + 2}</ExternalLink>
    </span>)}</>;
}

function PreparationCheck({ projectId, version, hasAbstract, stale }: {
  projectId: string; version: number; hasAbstract: boolean; stale: boolean;
}) {
  const [preview, setPreview] = useState<ManuscriptExportPreview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  // Use one on-demand PenPal preview across the shortlist. The publisher receives no draft or review data.
  async function check() {
    if (pending || stale) return;
    setPending(true);
    setPreview(undefined);
    setError("");
    const deadline = AbortSignal.timeout(15_000);
    try {
      const data = await requestJson<ManuscriptExportPreview>(
        "/api/projects/" + projectId + "/export?version=" + version + "&format=preview",
        { cache: "no-store", redirect: "error", signal: deadline });
      deadline.throwIfAborted();
      if (data.version !== version) throw new Error("This preview belongs to a different revision. Refresh the manuscript.");
      setPreview(data);
    } catch (failure) {
      setError(exportFailure(failure, "preview", deadline.aborted));
    } finally { setPending(false); }
  }

  if (stale) return <p className="notice warning">Refresh the manuscript before comparing its revision with journal instructions.</p>;
  const attention = preview?.readiness.checks.filter(check => !check.passed) ?? [];
  return <div className="form-stack">
    <div><h4>Manuscript revision {version + 1}</h4>
      <p>{hasAbstract ? "Abstract text found." : "No text found under an Abstract or Summary heading."} Check whether the journal specifies an abstract format or word limit.</p></div>
    <div><button type="button" className="button secondary" aria-disabled={pending}
      onClick={() => void check()}>{pending ? "Checking revision…" : preview ? "Refresh draft checks" : "Check saved revision"}</button></div>
    <p role="status">{pending ? "Reading the saved outline, references and review in PenPal…" : preview
      ? preview.readiness.eligible ? "PenPal’s default export checks passed." : "Some PenPal checks need attention."
      : "Compare your outline, references and review with the journal’s instructions. This check stays in PenPal."}</p>
    {error && <p role="alert" className="notice warning">{error}</p>}
    {preview && <>
      <dl className="journal-facts">
        <div><dt>References in the export</dt><dd>{preview.referenceCount} · {citationStyleLabels[preview.style]}</dd></div>
        <div><dt>PenPal checks needing attention</dt><dd>{attention.length
          ? <ul>{attention.map(item => <li key={item.label}>{item.label} · {item.detail}</li>)}</ul> : "None reported"}</dd></div>
      </dl>
      <details className="journal-details"><summary>Export headings ({preview.outline.length})</summary>
        {preview.outline.length ? <ol>{preview.outline.map(item =>
          <li key={item.id}>{item.level === 2 && "Subsection · "}{item.title}</li>)}</ol> : <p>No headings found.</p>}
      </details>
      <p><Link className="inline-link" href={projectPath(projectId, "write")}>Edit the manuscript</Link>
        {" · "}<Link className="inline-link" href={projectPath(projectId, "review")}>Inspect review findings</Link></p>
    </>}
    <p><strong>Publisher requirements remain unconfirmed.</strong> Check the current instructions for article type, length, section order, reference style and any required declarations.</p>
  </div>;
}

function JournalComparison({ matches, remove, clear, projectId, criteria, hasAbstract, stale }: {
  matches: JournalMatch[]; remove: (id: string) => void; clear: () => void;
  projectId: string; criteria: JournalSearchInput; hasAbstract: boolean; stale: boolean;
}) {
  return <section className="panel detail-panel form-stack journal-card" aria-label="Compare journals">
    <div className="heading-actions"><h3>Compare journals</h3>
      <button type="button" className="text-button inline-link" onClick={clear}>Clear comparison</button></div>
    <p role="status">{matches.length} of 3 selected. {matches.length === 1 ? "Choose another journal below." : "Shown in the original ranking order."}</p>
    <PreparationCheck projectId={projectId} version={criteria.version} hasAbstract={hasAbstract} stale={stale} />
    <div className="dataset-grid-scroll" role="region" tabIndex={0} aria-label="Selected journals">
      <table className="journal-compare">
        <thead><tr><th scope="col">Criteria</th>{matches.map(m => <th key={m.id} scope="col">
          <ExternalLink href={m.identity.url}>{m.title}</ExternalLink>
          <button type="button" className="text-button inline-link" onClick={() => remove(m.id)}>
            Remove<span className="sr-only"> {m.title}</span>
          </button>
        </th>)}</tr></thead>
        <tbody>
          <tr><th scope="row">Scope fit</th>{matches.map(m => <td key={m.id}>
            <ScopeFit match={m} />
          </td>)}</tr>
          <tr><th scope="row">Access</th>{matches.map(m => <td key={m.id}>
            {m.access ? <>{m.access.value === "open" ? "Open access" : "Mixed or subscription access"}<EvidenceLink {...m.access} /></> : unknown}
          </td>)}</tr>
          <tr><th scope="row">Fees</th>{matches.map(m => <td key={m.id}>
            <FeeDetails fees={m.fees} />
          </td>)}</tr>
          <tr><th scope="row">Index records</th>{matches.map(m => <td key={m.id}>
            {m.indexing.length ? m.indexing.map(({ value, evidence }) =>
              <div key={value}><ExternalLink href={evidence.url}>{value} listing</ExternalLink></div>) : unknown}
          </td>)}</tr>
          <tr><th scope="row">{manuscriptTypes[criteria.articleType]}</th>{matches.map(m => <td key={m.id}>
            {m.score.typeExample ? <ExternalLink href={m.score.typeExample.evidence.url}>Possible example ({m.score.typeExample.year})</ExternalLink>
              : "No example identified."} Acceptance of this article type is unconfirmed.
          </td>)}</tr>
          <tr><th scope="row">Author instructions</th>{matches.map(m => <td key={m.id}>
            {m.instructions ? <><ExternalLink href={m.instructions.value}>Read requirements</ExternalLink>
              <span className="journal-evidence-links">Link retrieved from <ExternalLink href={m.instructions.evidence.url}>{journalProviderNames[m.instructions.evidence.provider]}</ExternalLink>
                {" · "}<time dateTime={m.instructions.evidence.retrievedAt}>{date.format(new Date(m.instructions.evidence.retrievedAt))} UTC</time></span></>
              : <>Unavailable in these records. {m.website ? <ExternalLink href={m.website}>Check the journal website</ExternalLink> : "Ask the publisher for its current instructions."}</>}
          </td>)}</tr>
          <tr><th scope="row">Relationship</th>{matches.map(m => <td key={m.id}>
            {m.relationship === "ijsds" ? "IJSDS · Affiliated and editorially independent" : "No PenPal affiliation recorded"}
          </td>)}</tr>
          <tr><th scope="row">Retrieved</th>{matches.map(m => <td key={m.id}>
            <time dateTime={m.identity.retrievedAt}>{date.format(new Date(m.identity.retrievedAt))} UTC</time>
          </td>)}</tr>
        </tbody>
      </table>
    </div>
  </section>;
}

function JournalCard({ match, projectId, articleType, selected, full, toggle, target }: {
  selected: boolean; full: boolean; toggle: () => void; target: string; match: JournalMatch; projectId: string; articleType: JournalSearchInput["articleType"] }) {
  const score = match.score;
  return <article className="panel detail-panel form-stack journal-card">
    <div><h3>{match.title}</h3><p>{[match.publisher, match.issns.length ? `ISSN ${match.issns.join(" / ")}` : undefined].filter(Boolean).join(" · ")}</p></div>
    <div className="heading-actions">
      <label className="journal-fee"><input type="checkbox" checked={selected} disabled={!selected && full}
        onChange={toggle} />Compare<span className="sr-only"> {match.title}</span></label>
      {selected && <a className="inline-link" href={"#" + target}>View comparison</a>}
      {!selected && full && <span className="profile-field-note">Remove a journal to compare another.</span>}
    </div>
    <dl className="journal-facts">
      <div><dt>Scope</dt><dd>{match.scope ? <>{match.scope.value.join(", ") || "Publisher scope statement available"}<EvidenceLink {...match.scope} /></> : unknown}</dd></div>
      <div><dt>Access model</dt><dd>{match.access ? <>{match.access.value === "open" ? "Open access" : "Mixed or subscription access"}<EvidenceLink {...match.access} /></> : unknown}</dd></div>
      <div><dt>Publication fees</dt><dd><FeeDetails fees={match.fees} /></dd></div>
      <div><dt>Index records</dt><dd>{match.indexing.length ? <ul>{match.indexing.map(({ value, evidence }) =>
        <li key={value}><ExternalLink href={evidence.url}>{value} listing</ExternalLink></li>)}</ul> : unknown}</dd></div>
      <div><dt>Licence</dt><dd>{match.licences ? <>{match.licences.value.join(", ")}<EvidenceLink {...match.licences} /></> : unknown}</dd></div>
      <div><dt>Editorial policy</dt><dd>{match.editorial ? <>{match.editorial.value.join(", ")}<EvidenceLink {...match.editorial} /></> : unknown}</dd></div>
    </dl>
    <details className="journal-details">
      <summary>Why it matches</summary>
      <ul>
        <li>Scope relevance <ScopeFit match={match} /></li>
        <li>Article type {score.articleType}/20 · {score.typeExample
          ? <ExternalLink href={score.typeExample.evidence.url}>{score.typeExample.title} ({score.typeExample.year})</ExternalLink>
          : `No ${manuscriptTypes[articleType].toLowerCase()} example was identified in the retrieved records.`}</li>
        <li>{score.constraints === null ? "No fee, access or index constraints selected" : `Verified author constraints ${score.constraints}/20`}</li>
        <li>Editorial transparency {score.transparency}/10 · Based on available review policy and author instructions.</li>
      </ul>
      <p>Article examples cover the current and previous four calendar years.</p>
    </details>
    <details className="journal-details">
      <summary>Submission checklist</summary>
      <ul>
        <li>{selected ? <a className="inline-link" href={"#" + target}>Compare your saved revision with this journal</a>
          : "Select Compare to inspect your saved revision alongside the journal record."}</li>
        <li>Confirm the journal currently accepts {manuscriptTypes[articleType].toLowerCase()}.</li>
        <li>{match.instructions ? <ExternalLink href={match.instructions.value}>Check formatting, length, and required declarations in the author instructions</ExternalLink>
          : "Author instructions were unavailable in the retrieved records. Check the publisher for current requirements."}</li>
        <li>Confirm publication fees and licence terms with the journal.</li>
        <li><Link className="inline-link" href={projectPath(projectId, "review")}>Review manuscript findings before submission</Link>.</li>
      </ul>
    </details>
    <p>{match.relationship === "ijsds" ? "Relationship · IJSDS is affiliated and editorially independent." : "Relationship · No PenPal affiliation recorded."}</p>
    <p className="profile-field-note">Retrieved <time dateTime={match.identity.retrievedAt}>{date.format(new Date(match.identity.retrievedAt))} UTC</time>
      {" · "}<ExternalLink href={match.identity.url}>{journalProviderNames[match.identity.provider]} journal record</ExternalLink>
      {match.website && <> · <ExternalLink href={match.website}>Journal website</ExternalLink></>}</p>
  </article>;
}

export function JournalMatching({ projectId, title, version, keywords, hasAbstract }: {
  projectId: string; title: string; version: number; keywords: string; hasAbstract: boolean;
}) {
  const router = useRouter();
  const formId = useId();
  const [input, setInput] = useState<JournalSearchInput>({ version, keywords, articleType: "research", access: "any", fees: "any", indexing: "any" });
  const [result, setResult] = useState<{ report: JournalResponse; criteria: JournalSearchInput }>();
  const [pending, setPending] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  function toggleJournal(id: string) {
    setChosen(ids => ids.includes(id) ? ids.filter(item => item !== id) : ids.length < 3 ? [...ids, id] : ids);
  }
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const changed = result && Object.keys(input).some((key) => input[key as keyof JournalSearchInput] !== result.criteria[key as keyof JournalSearchInput]);
  async function search() {
    setPending(true);
    setError("");
    setStale(false);
    try {
      const report = await requestJson<JournalResponse>(`/api/projects/${projectId}/journals`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input), signal: AbortSignal.timeout(20_000) });
      setChosen([]);
      setResult({ report, criteria: input });
    } catch (failure) {
      setStale(failure instanceof ProjectRequestError && failure.status === 409);
      setError(failure instanceof Error ? failure.message : "The search did not complete. Try again.");
    } finally { setPending(false); }
  }
  return <section className="form-stack journal-workspace">
    <header className="page-heading"><div><h1>Journal match</h1><p>{title} · Saved manuscript revision {version + 1}</p></div></header>
    <div className="journal-layout">
      <form className="panel detail-panel form-stack" onSubmit={(event) => { event.preventDefault(); if (!pending && !stale) void search(); }}>
        <h2>Match criteria</h2>
        <div className="field"><label htmlFor={formId + "-keywords"}>Topic keywords</label>
          <input id={formId + "-keywords"} value={input.keywords} maxLength={180} minLength={2} required disabled={pending}
            onChange={(event) => setInput({ ...input, keywords: event.target.value })} />
          <p className="profile-field-note">PenPal sends these keywords to DOAJ, OpenAlex and Crossref. The manuscript {hasAbstract ? "and abstract stay" : "stays"} in PenPal. Multi-keyword searches need at least two terms in the journal’s title and scope or in one recent article title.</p>
        </div>
        <div className="field"><label htmlFor={formId + "-type"}>Article type</label>
          <select id={formId + "-type"} value={input.articleType} disabled={pending} onChange={(event) => {
            const value = event.target.value;
            if (value === "research" || value === "review" || value === "theoretical") setInput({ ...input, articleType: value });
          }}>{Object.entries(manuscriptTypes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></div>
        <div className="field"><label htmlFor={formId + "-access"}>Access model</label>
          <select id={formId + "-access"} value={input.access} disabled={pending}
            onChange={(event) => setInput({ ...input, access: event.target.value === "open" ? "open" : "any" })}>
            <option value="any">Any access model</option><option value="open">Open access only</option>
          </select></div>
        <label className="journal-fee"><input type="checkbox" checked={input.fees === "none"} disabled={pending}
          onChange={(event) => setInput({ ...input, fees: event.target.checked ? "none" : "any" })} />Confirmed no author fees</label>
        <div className="field"><label htmlFor={formId + "-index"}>Index</label>
          <select id={formId + "-index"} value={input.indexing} disabled={pending} onChange={(event) => {
            const value = event.target.value;
            setInput({ ...input, indexing: value === "doaj" || value === "openalex" ? value : "any" });
          }}><option value="any">Any index coverage</option><option value="doaj">Listed in DOAJ</option><option value="openalex">Listed in OpenAlex</option></select></div>
        <div><button className="button primary" type="submit" disabled={pending || stale}>{pending ? "Finding journals…" : "Find journals"}</button></div>
      </form>
      <section className="form-stack" aria-labelledby={formId + "-results"}>
        <h2 id={formId + "-results"} className="review-summary-heading"><EttaAvatar />Matching journals</h2>
        {pending && <p role="status">Checking journal directories…</p>}
        {error && <div className="notice warning" role="alert"><p>{error}</p>{stale && <button className="button secondary" type="button"
          onClick={() => router.refresh()}>Refresh manuscript</button>}</div>}
        {!result && !pending && !error && <p>Review the keywords and author constraints, then look up matching journals.</p>}
        {result && <>
          {changed && <p className="notice">Showing results for the previous criteria.</p>}
          <p role="status">{result.report.matches.length ? `${result.report.matches.length} ${result.report.matches.length === 1 ? "journal" : "journals"} matched.`
            : "No journals matched the criteria in the available records."}</p>
          <p className="profile-field-note">{journalProviders.map((provider) => `${journalProviderNames[provider]} · ${statuses[result.report.coverage[provider]]}`).join(" | ")}</p>
          {chosen.length > 0 && <div tabIndex={-1} id={formId + "-comparison"}>
            <JournalComparison matches={result.report.matches.filter(m => chosen.includes(m.id))}
              projectId={projectId} criteria={result.criteria} hasAbstract={hasAbstract} stale={stale}
              remove={toggleJournal} clear={() => setChosen([])} />
          </div>}
          {result.report.matches.map((match) => <JournalCard key={match.id} match={match} projectId={projectId}
            articleType={result.criteria.articleType} selected={chosen.includes(match.id)} full={chosen.length >= 3}
            toggle={() => toggleJournal(match.id)} target={formId + "-comparison"} />)}
        </>}
      </section>
    </div>
  </section>;
}
