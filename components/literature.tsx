"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Bookmark, BookOpen, ChevronDown, ExternalLink, Info, Search, Sparkles } from "lucide-react";
import { ProjectRequestError, projectRequest } from "@/lib/api-client";
import { projectPath, type DiscoveryRecord, type SavedSource, type SearchInput } from "@/lib/workflow";
import { AccessBadge, EttaHeading, Modal, VerificationBadge } from "@/components/primitives";

const metadata = (source: DiscoveryRecord) => [
  source.authors.length > 3 ? source.authors[0] + " et al." : source.authors.join(", "),
  source.year,
  source.publication,
].filter(Boolean).join(" · ");

type SearchNotice =
  | { kind: "validation" | "cancelled"; message: string }
  | { kind: "failure"; message: string; input: SearchInput; retryable: boolean; traceId?: string; signIn: boolean };

function selectOptions(label: string, options: [string, string][], value: string, onChange: (value: string) => void) {
  return <label className="filter">
    <span className="sr-only">{label}</span>
    <span className="select-wrap">
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([value, title]) => <option value={value} key={value}>{title}</option>)}
      </select>
      <ChevronDown size={15} aria-hidden="true" />
    </span>
  </label>;
}

export function Literature({ projectId, title, initialSources, initialSource }: {
  projectId: string; title: string; initialSources: SavedSource[]; initialSource?: SavedSource;
}) {
  const [query, setQuery] = useState(title);
  const [year, setYear] = useState<SearchInput["year"]>("all");
  const [access, setAccess] = useState<SearchInput["access"]>("all");
  const [publication, setPublication] = useState<SearchInput["publication"]>("all");
  const [results, setResults] = useState<{ query: string; records: DiscoveryRecord[] } | null>(null);
  const [saved, setSaved] = useState(initialSources);
  const [selected, setSelected] = useState<DiscoveryRecord | null>(initialSource ?? null);
  const [tab, setTab] = useState<"find" | "saved">(initialSource ? "saved" : "find");
  const [ettaOpen, setEttaOpen] = useState(false);
  const [searching, setSearching] = useState<SearchInput | null>(null);
  const [saving, setSaving] = useState(false);
  const [searchNotice, setSearchNotice] = useState<SearchNotice | null>(null);
  const [sourceError, setSourceError] = useState("");
  const active = useRef<AbortController | null>(null);
  const saveBusy = useRef(false);
  useEffect(() => () => active.current?.abort(), []);

  const sameSource = (a: DiscoveryRecord, b: DiscoveryRecord) => a.workId === b.workId || Boolean(a.doi && a.doi === b.doi);
  const selectedSaved = selected ? saved.find((source) => sameSource(source, selected)) : undefined;

  function startSearch() {
    const term = query.trim();
    if (term.length < 2 || term.length > 220) {
      setSearchNotice({ kind: "validation", message: "Enter 2–220 characters to search." });
      return;
    }
    void runSearch({ action: "search", query: term, year, access, publication });
  }

  async function runSearch(input: SearchInput) {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setSearching(input);
    setSearchNotice(null);
    setEttaOpen(false);
    setSelected(null);
    setTab("find");
    try {
      const response = await projectRequest<{ results: DiscoveryRecord[] }>(projectId, "POST", input, request.signal);
      if (active.current === request && !request.signal.aborted) {
        setResults({ query: input.query, records: response.results });
      }
    } catch (error) {
      if (active.current !== request || request.signal.aborted) return;
      const failure = error instanceof ProjectRequestError ? error : null;
      setSearchNotice({
        kind: "failure",
        input,
        message: failure?.message ?? "We couldn’t connect to PenPal. Your search terms are still here.",
        retryable: failure?.retryable ?? true,
        traceId: failure?.traceId,
        signIn: failure?.status === 401,
      });
    } finally {
      if (active.current === request) {
        active.current = null;
        setSearching(null);
      }
    }
  }

  function cancelSearch() {
    if (!active.current) return;
    active.current.abort();
    active.current = null;
    setSearching(null);
    setSearchNotice({ kind: "cancelled", message: "Search stopped. Your search terms are still here." });
  }

  function review(source: DiscoveryRecord) {
    setSelected(source);
    setSourceError("");
    window.scrollTo({ top: 0 });
  }

  async function save(record: DiscoveryRecord) {
    if (saveBusy.current) return;
    saveBusy.current = true;
    setSaving(true);
    setSourceError("");
    try {
      const { source } = await projectRequest<{ source: SavedSource }>(projectId, "POST", {
        action: "save", workId: record.workId,
      });
      setSaved((previous) => [source, ...previous.filter((item) => item.id !== source.id)]);
      setSelected(source);
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : "Could not save this source.");
    } finally {
      saveBusy.current = false;
      setSaving(false);
    }
  }

  if (selected) {
    const entry = selectedSaved ?? selected;
    const date = new Date(entry.retrievedAt).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });
    return (
      <section>
        <button className="text-button inline-link" onClick={() => setSelected(null)} disabled={saving}>
          <ArrowLeft size={17} aria-hidden="true" />{tab === "find" ? "Search results" : "Saved sources"}
        </button>
        <header className="page-heading heading-actions source-heading">
          <div><h1>{entry.title}</h1><p>{metadata(entry)}</p></div>
          {selectedSaved
            ? <Link className="button primary" href={projectPath(projectId, "write")}>Open draft <ArrowRight size={18} aria-hidden="true" /></Link>
            : <button className="button primary" disabled={saving} onClick={() => void save(entry)}>
              <Bookmark size={18} aria-hidden="true" />{saving ? "Saving and checking…" : "Save source"}
            </button>}
        </header>
        {sourceError && <p className="notice warning" role="alert">{sourceError}</p>}
        <div className="detail-grid">
          <article className="panel detail-panel">
            <h2>What you can read</h2>
            <AccessBadge abstract={entry.abstract} />
            {entry.abstract ? <><h3>Abstract preview</h3><p className="abstract">{entry.abstract}</p></>
              : <p>A readable abstract was unavailable from OpenAlex. Open the source record to look for accessible text.</p>}
            <div className="source-location">
              <h3>Source location</h3>
              <a className="inline-link" href={entry.url} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden="true" />OpenAlex record</a>
              <p>Retrieved from OpenAlex · {date}</p>
            </div>
          </article>
          <aside className="panel detail-panel checks">
            <h2>Citation checks</h2>
            <h3>Bibliographic metadata</h3>
            {selectedSaved ? <VerificationBadge status={selectedSaved.verification} /> : <span className="badge neutral"><Info size={15} aria-hidden="true" />Check when saved</span>}
            {selectedSaved?.verification === "verified" && <p>The DOI, title, first author and publication year match Crossref.</p>}
            {selectedSaved?.verification === "conflict" && <p>The records disagree. Review the DOI and source before citing it.</p>}
            {selectedSaved?.verification === "unresolved" && <p>There isn’t enough matching metadata to verify this reference.</p>}
            {selectedSaved?.verification === "unavailable" && <p>Crossref didn’t respond. <button className="text-button inline-link" onClick={() => void save(entry)} disabled={saving}>{saving ? "Checking…" : "Retry verification"}</button></p>}
            {entry.doi && <a className="inline-link doi" href={"https://doi.org/" + entry.doi.split("/").map(encodeURIComponent).join("/")} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden="true" />{entry.doi}</a>}
            <div className="status-divider">
              <h3>Claim support</h3><span className="badge neutral"><Info size={15} aria-hidden="true" />Unassessed</span>
              <p>Review the available text against the specific sentence you want to cite.</p>
            </div>
          </aside>
        </div>
        {selectedSaved && <p className="badge success saved-note" role="status"><Bookmark size={15} aria-hidden="true" />Saved to your project</p>}
      </section>
    );
  }

  const ettaBody = (
    <>
      <p className="scope"><strong>Search scope</strong><span>{title}</span></p>
      <p className="etta-query">{query.trim() || "Enter your topic in the search field."}</p>
      <p className="etta-note">Etta sends these search terms to OpenAlex and returns the matching records.</p>
      <button className="button secondary" type="button" onClick={startSearch} disabled={Boolean(searching)}><Search size={17} aria-hidden="true" />Run search</button>
    </>
  );
  const sourceList = tab === "saved" ? saved : results?.records;
  const previousResults = tab === "find" && Boolean(searching || searchNotice);

  return (
    <section>
      <header className="page-heading"><h1>Find literature</h1><p>Search scholarly records for this project.</p></header>
      <div className="segmented" aria-label="Literature views">
        <button type="button" aria-pressed={tab === "find"} onClick={() => setTab("find")}>Discover</button>
        <button type="button" aria-pressed={tab === "saved"} onClick={() => setTab("saved")}>Saved sources{saved.length ? " (" + saved.length + ")" : ""}</button>
      </div>
      {tab === "find" && (
        <form className="search-form" onSubmit={(event) => { event.preventDefault(); if (!searching) startSearch(); }}>
          <label className="search-field">
            <Search size={20} aria-hidden="true" /><span className="sr-only">Search scholarly records</span>
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
              minLength={2} maxLength={220} required placeholder="Enter a research topic" />
          </label>
          {searching
            ? <button key="cancel" className="button secondary" type="button" onClick={cancelSearch}>Stop search</button>
            : <button key="submit" className="button primary" type="submit"><Search size={18} aria-hidden="true" />Search</button>}
          <button className="button etta-mobile" type="button" onClick={() => setEttaOpen(true)}><Sparkles size={18} aria-hidden="true" />Ask Etta</button>
          <div className="filters">
            {selectOptions("Publication year", [["all", "Any year"], ["2020", "2020 onward"], ["2015", "2015 onward"], ["2010", "2010 onward"]], year, (value) => setYear(value as SearchInput["year"]))}
            {selectOptions("Access level", [["all", "Any access level"], ["abstract", "Has abstract"], ["metadata", "Metadata only"]], access, (value) => setAccess(value as SearchInput["access"]))}
            {selectOptions("Publication type", [["all", "Any publication type"], ["article", "Article"], ["book", "Book"], ["report", "Report"]], publication, (value) => setPublication(value as SearchInput["publication"]))}
          </div>
        </form>
      )}
      {tab === "find" && searching && <p className="notice discovery-notice" role="status">Searching OpenAlex for <strong>{searching.query}</strong>…</p>}
      {tab === "find" && searchNotice && (
        searchNotice.kind === "failure" ? (
          <div className="notice warning discovery-notice">
            <p role="alert">{searchNotice.message}</p>
            <p>Search for <strong>{searchNotice.input.query}</strong></p>
            {searchNotice.traceId && <p className="discovery-reference">Support reference {searchNotice.traceId}</p>}
            {searchNotice.retryable && (
              <button className="button secondary" type="button" onClick={() => void runSearch(searchNotice.input)}>
                Retry search
              </button>
            )}
            {searchNotice.signIn && <Link className="button secondary" href="/login">Sign in</Link>}
          </div>
        ) : <p className={searchNotice.kind === "validation" ? "notice warning" : "notice"} role="status">{searchNotice.message}</p>
      )}
      <div className="split">
        <div className="source-list">
          {sourceList?.length ? (
            <>
              <p className="result-count" aria-live="polite">
                {previousResults ? `Previous results · ${sourceList.length}` : `${sourceList.length} ${tab === "saved" ? "saved" : "found"}`}
                {" "}{sourceList.length === 1 ? "source" : "sources"}
                {tab === "find" && <> for <strong>{results?.query}</strong></>}
              </p>
              <ul>
                {sourceList.map((source) => (
                  <li className="panel source-card" key={source.workId}>
                    <span className="tile-icon"><BookOpen aria-hidden="true" size={20} /></span>
                    <div><h2>{source.title}</h2><p>{metadata(source)}</p>
                      <div className="badges"><AccessBadge abstract={source.abstract} />
                        {"verification" in source && <VerificationBadge status={(source as SavedSource).verification} />}
                      </div>
                    </div>
                    <button className="button secondary" type="button" onClick={() => review(source)}>
                      Review source <ArrowRight aria-hidden="true" size={16} />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : !previousResults && (
            <div className="panel empty-panel">
              <span className="tile-icon"><BookOpen size={23} aria-hidden="true" /></span>
              <h2>{tab === "saved" ? "No saved sources yet" : results ? "No matching records" : "Search your research topic"}</h2>
              <p>{tab === "saved" ? "Sources you save appear here." : results ? "Edit your search terms or remove a filter." : "Use keywords and a place to explore the literature. Check what you can read before saving a source."}</p>
            </div>
          )}
        </div>
        {tab === "find" && <aside className="panel etta-desktop"><EttaHeading />{ettaBody}</aside>}
      </div>
      {ettaOpen && <Modal title="Ask Etta" onClose={() => setEttaOpen(false)}>{ettaBody}</Modal>}
    </section>
  );
}
