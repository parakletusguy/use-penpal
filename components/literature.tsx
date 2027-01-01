"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Bookmark, BookOpen, ChevronDown, ExternalLink, Info, Plus, Search } from "lucide-react";
import { projectRequest } from "@/lib/api-client";
import { citationGuidance, citationRetry, literatureMatch, withLatestChecks } from "@/lib/literature-source";
import { verificationLabels, discoverySubjects, hasOpenAlexOnlyFilters, citationDraftPath, searchesCrossref, type DiscoveryRecord, type DuplicateReview, type EvidencePassage,
  type SavedSource, type SearchInput, type SourceSaveResponse } from "@/lib/workflow";
import { openAlexCountries } from "@/lib/openalex-countries";
import { AccessBadge, EttaAvatar, EttaHeading, Modal, UserSuppliedBadge, VerificationBadge } from "@/components/primitives";
import { useDiscovery } from "@/components/use-discovery";
import { AddSourceDialog } from "@/components/add-source-dialog";
import { DuplicateReviewDetails } from "@/components/duplicate-review";
import { SourceTextPanel } from "@/components/source-text-panel";
import { EvidenceSearch } from "@/components/evidence-search";
import { LiteratureMatrix } from "@/components/literature-matrix";
import { PublicationStatusPanel } from "@/components/publication-status";

const metadata = (source: DiscoveryRecord) => [
  source.authors.length > 3 ? source.authors[0] + " et al." : source.authors.join(", "),
  source.year,
  source.publication,
].filter(Boolean).join(" · ");

const retrievalDate = (value: string) =>
  new Date(value).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });
const resultKey = (source: DiscoveryRecord) => "id" in source ? String(source.id) : source.doi ?? source.workId;

const subjectOptions = [["", "Any subject"], ...discoverySubjects] as const;
const affiliationOptions = [["", "Any affiliation country"], ...openAlexCountries] as const;

function selectOptions(label: string, options: readonly (readonly [string, string])[], value: string, onChange: (value: string) => void) {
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

export function Literature({ projectId, title, initialSources, initialSource, initialPassage, meaningAvailable,
  synthesisAvailable, matrixAvailable }: {
  projectId: string; title: string; initialSources: SavedSource[]; initialSource?: SavedSource;
  initialPassage?: EvidencePassage | null; meaningAvailable: boolean; synthesisAvailable: boolean; matrixAvailable: boolean;
}) {
  const discovery = useDiscovery(projectId, title);
  const { input, job, lastSuccess, action, failure, pending } = discovery;
  const { query, year, access, publication, subject, affiliationCountry } = input;
  const openAlexOnly = hasOpenAlexOnlyFilters(input);
  const previousSubject = discoverySubjects.find(([code]) => code === lastSuccess?.input.subject)?.[1];
  const previousAffiliation = openAlexCountries.find(([code]) => code === lastSuccess?.input.affiliationCountry)?.[1];
  const resultScope = [previousSubject, previousAffiliation && `${previousAffiliation} affiliation`].filter(Boolean).join(" · ");
  const [saved, setSaved] = useState(initialSources);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [verification, setVerification] = useState("");
  const [abstract, setAbstract] = useState("");
  const libraryInput = useRef<HTMLInputElement>(null);
  function clearLibraryFilters() {
    setLibraryQuery(""); setVerification(""); setAbstract("");
    libraryInput.current?.focus();
  }
  const [selected, setSelected] = useState<DiscoveryRecord | null>(initialSource ?? null);
  const [linkedPassage, setLinkedPassage] = useState(initialPassage);
  const [tab, setTab] = useState<"find" | "saved" | "evidence" | "matrix">(
    initialPassage !== undefined ? "evidence" : initialSource ? "saved" : "find",
  );
  const [ettaOpen, setEttaOpen] = useState(false);
  const [addSource, setAddSource] = useState<"doi" | "manual" | null>(null);
  const [duplicates, setDuplicates] = useState<{ details: DuplicateReview; reviewed: string[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [validation, setValidation] = useState("");
  const [sourceError, setSourceError] = useState("");
  const saveBusy = useRef(false);
  const sourceHeading = useRef<HTMLHeadingElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const checksHeading = useRef<HTMLHeadingElement>(null);
  const saveError = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (sourceError && document.activeElement === document.body) saveError.current?.focus();
  }, [sourceError]);
  const resultControlPrefix = useId();
  const reviewOpener = useRef<string | null>(null);
  const restoreListFocus = useRef(false);

  useEffect(() => {
    if (selected) {
      sourceHeading.current?.focus({ preventScroll: true });
    } else if (restoreListFocus.current) {
      restoreListFocus.current = false;
      const opener = reviewOpener.current ? document.getElementById(reviewOpener.current) : null;
      reviewOpener.current = null;
      (opener ?? listHeading.current)?.focus();
    }
  }, [selected]);

  const starting = action?.kind === "start";
  const retrying = action?.kind === "retry";
  const stopping = action?.kind === "cancel";
  const uncertainStart = failure?.recovery?.kind === "start";
  const canStart = !action && !pending && !uncertainStart;

  const { saved: selectedSaved, differentDoi } = selected ? literatureMatch(selected, saved) : {};
  const retry = selectedSaved && citationRetry(selectedSaved);

  function startSearch(search: SearchInput = input) {
    if (!canStart) return;
    const term = search.query.trim();
    if (term.length < 2 || term.length > 220) {
      setValidation("Enter 2–220 characters to search.");
      return;
    }
    setValidation("");
    setEttaOpen(false);
    setSelected(null);
    setTab("find");
    if (search.includeCrossref !== input.includeCrossref) {
      discovery.edit({ includeCrossref: search.includeCrossref });
    }
    discovery.start({ ...search, query: term });
  }

  function editSearch(changes: Partial<SearchInput>) {
    setValidation("");
    discovery.edit(changes.query === undefined ? changes : { ...changes, includeCrossref: false });
  }

  function review(source: DiscoveryRecord) {
    setSelected(source);
    setSourceError("");
    window.scrollTo({ top: 0 });
  }

  function updateSaved(source: SavedSource) {
    setSaved((previous) => [withLatestChecks(source, previous.find((item) => item.id === source.id)),
      ...previous.filter((item) => item.id !== source.id)]);
  }

  function showSaved(source: SavedSource) {
    updateSaved(source);
    review(source);
  }

  async function save(record: DiscoveryRecord, reviewed: string[] = []) {
    const input = selectedSaved ? retry : record.workId && !differentDoi
      ? { action: "save", workId: record.workId } : { action: "save-doi", doi: record.doi };
    if (!input || saveBusy.current) return;
    saveBusy.current = true;
    setSaving(true);
    setSourceError("");
    try {
      const result = await projectRequest<SourceSaveResponse>(projectId, "POST", { ...input, keepSeparateFrom: reviewed });
      if ("duplicateReview" in result) {
        setDuplicates({ details: result.duplicateReview, reviewed });
        return;
      }
      const { source } = result;
      setDuplicates(null);
      updateSaved(source);
      if (record.doi && source.doi !== record.doi) {
        setSourceError("The returned DOI differs from this search result. Review the saved record before citing.");
        return;
      }
      review(record.crossrefMatch ? { ...source, crossrefMatch: record.crossrefMatch } : source);
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : "Could not save this source.");
    } finally {
      saveBusy.current = false;
      setSaving(false);
    }
  }

  if (selected) {
    const entry = selectedSaved ?? selected;
    const guidance = selectedSaved && citationGuidance(selectedSaved);
    const crossrefOnly = entry.provider === "crossref";
    const isManual = entry.provider === "manual";
    const date = retrievalDate(entry.retrievedAt);
    return (
      <section>
        <button className="text-button inline-link" type="button" onClick={() => {
          restoreListFocus.current = true;
          setSelected(null);
          setLinkedPassage(undefined);
        }} disabled={saving}>
          <ArrowLeft size={17} aria-hidden="true" />{tab === "find" ? "Search results" : tab === "evidence" ? "Find evidence" : "Saved sources"}
        </button>
        <header className="page-heading heading-actions source-heading">
          <div><h1 ref={sourceHeading} tabIndex={-1}>{entry.title}</h1><p>{metadata(entry)}</p></div>
          {guidance && selectedSaved ? guidance.available
            ? <Link className="button primary" href={citationDraftPath(projectId, selectedSaved.id)} prefetch={false}>Open draft <ArrowRight size={18} aria-hidden="true" /></Link>
            : <button type="button" className="button primary" onClick={() => checksHeading.current?.focus()}>Review citation checks</button>
            : !differentDoi?.doi && <button className="button primary" disabled={saving} onClick={() => void save(entry)}>
              <Bookmark size={18} aria-hidden="true" />{saving ? "Saving and checking…" : differentDoi ? "Check and save by DOI" : "Save source"}
            </button>}
        </header>
        {differentDoi && <div className="notice warning discovery-notice">
          <p>{differentDoi.doi
            ? "This OpenAlex record has a different DOI in your library. Compare both identifiers before citing."
            : "Your saved OpenAlex record has no DOI. Check this DOI with OpenAlex and Crossref to update the reference."}</p>
          <p>Search result · {entry.doi}</p>
          {differentDoi.doi && <p>Saved source · {differentDoi.doi}</p>}
          <button type="button" className="button secondary" disabled={saving} onClick={() => review(differentDoi)}>Review saved record</button>
        </div>}
        {sourceError && !duplicates && <p ref={saveError} tabIndex={-1} className="notice warning" role="alert">{sourceError}</p>}
        <p className={guidance ? guidance.available ? "notice" : "notice warning" : "sr-only"} role="status" aria-atomic="true">
          {guidance && <><strong>Saved to your project.</strong> {guidance.message}</>}
        </p>
        <div className="detail-grid">
          <article className="panel detail-panel">
            <h2>What you can read</h2>
            <AccessBadge abstract={entry.abstract} />
            {entry.abstract ? <><h3>Abstract preview</h3><p className="abstract">{entry.abstract}</p></>
              : <p>{isManual ? "This entry contains the bibliographic details you supplied."
                : crossrefOnly ? "PenPal retrieved metadata from Crossref. Open the DOI to look for readable text."
                : "A readable abstract was unavailable from OpenAlex. Open the source record to look for accessible text."}</p>}
            <div className="source-location">
              <h3>Source location</h3>
              {entry.url && <a className="inline-link" href={entry.url} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden="true" />{isManual ? "Open supplied link" : crossrefOnly ? "Open DOI" : "OpenAlex record"}</a>}
              <p>{isManual ? "Entered manually" : "Retrieved from " + (crossrefOnly ? "Crossref" : "OpenAlex")} · {date}</p>
            </div>
            {selected.crossrefMatch && (
              <div className="source-location">
                <h3>Crossref record for this DOI</h3>
                <p>{selected.crossrefMatch.title}</p>
                <p>{[selected.crossrefMatch.authors.join(", "), selected.crossrefMatch.year,
                  selected.crossrefMatch.publication].filter(Boolean).join(" · ")}</p>
                <p>Retrieved from Crossref · {retrievalDate(selected.crossrefMatch.retrievedAt)}</p>
                {selected.crossrefMatch.url && <a className="inline-link" href={selected.crossrefMatch.url} target="_blank" rel="noreferrer">
                  <ExternalLink size={16} aria-hidden="true" />Open DOI
                </a>}
              </div>
            )}
            {selectedSaved && <SourceTextPanel key={selectedSaved.id} projectId={projectId} sourceId={selectedSaved.id}
              linkedPassage={linkedPassage} />}
          </article>
          <aside className="panel detail-panel checks">
            <h2 ref={checksHeading} tabIndex={-1}>Citation checks</h2>
            <h3>Bibliographic metadata</h3>
            {isManual ? <UserSuppliedBadge /> : selectedSaved ? <VerificationBadge status={selectedSaved.verification} /> : <span className="badge neutral"><Info size={15} aria-hidden="true" />Check when saved</span>}
            {selectedSaved?.verification === "verified" && <p>The DOI, title, first author and publication year match Crossref.</p>}
            {selectedSaved?.verification === "conflict" && <p>The records disagree. Review the DOI and source before citing it.</p>}
            {selectedSaved?.verification === "unresolved" && <p>{isManual ? "The draft labels this citation as user supplied."
              : crossrefOnly ? "Verification needs matching metadata from OpenAlex." : "There isn’t enough matching metadata to verify this reference."}</p>}
            {selectedSaved?.verification === "unavailable" && <p>{crossrefOnly ? "OpenAlex couldn’t complete the check." : "Crossref didn’t respond."}</p>}
            {retry && <button type="button" className="text-button inline-link" onClick={() => void save(entry)}
              aria-disabled={saving}>{saving ? "Checking…" : "Retry verification"}</button>}
            {selectedSaved && <PublicationStatusPanel key={selectedSaved.id} projectId={projectId} source={selectedSaved}
              onChecked={(id, status) => setSaved((previous) =>
                previous.map((item) => item.id === id ? withLatestChecks(item, { ...selectedSaved, publicationStatus: status }) : item))} />}
            {entry.doi && <a className="inline-link doi" href={"https://doi.org/" + entry.doi.split("/").map(encodeURIComponent).join("/")} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden="true" />{entry.doi}</a>}
            <div className="status-divider">
              <h3>Claim support</h3><span className="badge neutral"><Info size={15} aria-hidden="true" />Unassessed</span>
              <p>Review the available text against the specific sentence you want to cite.</p>
            </div>
          </aside>
        </div>
        {duplicates && <Modal title="Review similar sources" onClose={() => { setDuplicates(null); setSourceError(""); }}>
          <DuplicateReviewDetails projectId={projectId} review={duplicates.details} saving={saving} error={sourceError}
            onBack={() => { setDuplicates(null); setSourceError(""); }}
            onKeep={() => void save(entry, [...duplicates.reviewed, ...duplicates.details.candidates.map((source) => source.id)])} />
        </Modal>}
      </section>
    );
  }

  const ettaBody = (
    <>
      <p className="scope"><strong>Search scope</strong><span>{title}</span></p>
      <p className="etta-query">{query.trim() || "Enter your topic in the search field."}</p>
      <p className="etta-note">Etta sends these search terms to OpenAlex. You can also include Crossref in Discover.</p>
      <button className="button secondary" type="button" onClick={() => startSearch()} disabled={!canStart}><Search size={17} aria-hidden="true" />Run search</button>
    </>
  );
  const terms = libraryQuery.trim().toLowerCase().replace(/https?:\/\/(?:dx\.)?doi\.org\//g, "").split(/\s+/).filter(Boolean);
  const sourceList = tab === "saved" ? saved.filter(source => {
    const state = source.provider === "manual" ? "manual" : source.verification;
    if (verification && verification !== state) return false;
    if (abstract && (abstract === "yes") !== Boolean(source.abstract?.trim())) return false;
    const record = [source.title, ...source.authors, source.doi, source.year, source.publication].join(" ").toLowerCase();
    return terms.every(term => record.includes(term));
  }) : lastSuccess?.results;
  const previousResults = tab === "find" && Boolean(starting || uncertainStart || job?.status !== "succeeded");
  const showEmpty = tab === "saved" || (!action && !pending && !validation && !failure &&
    (!job || job.status === "succeeded"));
  const searchInProgress = starting || retrying || pending;
  const quotaExhausted = job?.errorCode === "discovery_quota_exhausted";
  const searchWithCrossref = { ...input, includeCrossref: true };
  const canSearchWithCrossref = canStart && job?.errorCode === "discovery_provider_unavailable" &&
    job.coverage?.openalex === "unavailable" && !searchesCrossref(job.input) && searchesCrossref(searchWithCrossref);
  const coverage = lastSuccess?.coverage;
  const coverageLimited = coverage?.openalex === "unavailable" || coverage?.crossref === "unavailable";

  return (
    <section>
      <header className="page-heading">
        <h1 ref={listHeading} tabIndex={-1}>{tab === "matrix" ? "Literature matrix" : tab === "evidence" ? "Find evidence" : "Find literature"}</h1>
        <p>{tab === "matrix" ? "Compare study details across your saved sources." : tab === "evidence" ?
          "Search the text attached to this project’s saved sources." : "Search scholarly records for this project."}</p>
      </header>
      <div className="heading-actions literature-actions">
        <div className="segmented" aria-label="Literature views">
          <button type="button" aria-pressed={tab === "find"} onClick={() => setTab("find")}>Discover</button>
          <button type="button" aria-pressed={tab === "saved"} onClick={() => setTab("saved")}>Saved sources{saved.length ? " (" + saved.length + ")" : ""}</button>
          <button type="button" aria-pressed={tab === "evidence"} onClick={() => setTab("evidence")}>Evidence</button>
          <button type="button" aria-pressed={tab === "matrix"} onClick={() => setTab("matrix")}>Matrix</button>
        </div>
        {(tab === "find" || tab === "saved") && <div className="literature-source-actions">
          <button className="button secondary" type="button" onClick={() => setAddSource("doi")}>
            <Plus size={18} aria-hidden="true" />Add by DOI
          </button>
          <button className="button secondary" type="button" onClick={() => setAddSource("manual")}>Add manually</button>
        </div>}
      </div>
      {tab === "find" && (
        <form className="search-form" onSubmit={(event) => { event.preventDefault(); startSearch(); }}>
          <label className="search-field">
            <Search size={20} aria-hidden="true" /><span className="sr-only">Search scholarly records</span>
            <input type="search" value={query} onChange={(event) => editSearch({ query: event.target.value })}
              minLength={2} maxLength={220} required placeholder="Enter a research topic" />
          </label>
          {pending
            ? <button key="cancel" className="button secondary" type="button" disabled={Boolean(action)} onClick={discovery.cancel}>{stopping ? "Stopping…" : "Stop search"}</button>
            : <button key="submit" className="button primary" disabled={!canStart} type="submit"><Search size={18} aria-hidden="true" />Search</button>}
          <button className="button etta-mobile" type="button" onClick={() => setEttaOpen(true)}><EttaAvatar />Ask Etta</button>
          <div className="filters">
            {selectOptions("Publication year", [["all", "Any year"], ["2020", "2020 onward"], ["2015", "2015 onward"], ["2010", "2010 onward"]], year, (value) => editSearch({ year: value as SearchInput["year"] }))}
            {selectOptions("Access level", [["all", "Any access level"], ["abstract", "Has abstract"], ["metadata", "Metadata only"]], access, (value) => editSearch({ access: value as SearchInput["access"] }))}
            {selectOptions("Publication type", [["all", "Any publication type"], ["article", "Article"], ["book", "Book"], ["report", "Report"]], publication, (value) => editSearch({ publication: value as SearchInput["publication"] }))}
            {selectOptions("Subject area", subjectOptions, subject ?? "", (value) => editSearch({ subject: (value || undefined) as SearchInput["subject"] }))}
            {selectOptions("Author affiliation country", affiliationOptions, affiliationCountry ?? "", (value) => editSearch({ affiliationCountry: value || undefined }))}
          </div>
          {openAlexOnly
            ? <p className="search-permission">Only OpenAlex supports subject area and author affiliation country filters.</p>
            : <label className="check search-permission">
              <input type="checkbox" checked={Boolean(input.includeCrossref)}
                onChange={(event) => editSearch({ includeCrossref: event.target.checked })} />
              <span>Also send these search terms to Crossref.</span>
            </label>}
          {!openAlexOnly && input.includeCrossref && access === "abstract" &&
            <p className="search-permission">Only OpenAlex is searched with the abstract filter.</p>}
        </form>
      )}
      {tab === "find" && (
        <>
          {validation && <p className="notice warning" role="alert">{validation}</p>}
          {action?.kind === "resume" && <p className="notice" role="status">Checking for your latest search…</p>}
          {searchInProgress && !failure && (
            <p className="notice discovery-notice" role="status">
              {stopping ? "Stopping search for " : starting ? "Starting search for " : retrying ? "Retrying search for " :
                job?.status === "queued" ? "Search queued for " : "Searching for "}
              <strong>{starting ? action.input.query : job?.input.query}</strong>…
            </p>
          )}
          {failure ? (
            <div className="notice warning discovery-notice">
              <p role="alert">{failure.message}</p>
              {failure.recovery?.kind === "start" && <p>Search for <strong>{failure.recovery.input.query}</strong></p>}
              {failure.recovery && <button className="button secondary" type="button" onClick={discovery.recover}>
                {failure.recovery.kind === "status" ? "Check search status" : failure.recovery.kind === "resume" ?
                  "Check latest search" : failure.recovery.kind === "cancel" ? "Try stopping again" : "Retry search"}
              </button>}
              {uncertainStart && <button className="button secondary" type="button" onClick={discovery.resume}>Check latest search</button>}
              {failure.signIn && <Link className="button secondary" href="/login">Sign in</Link>}
            </div>
          ) : !searchInProgress && (
            <>
              {job?.status === "cancelled" && <p className="notice" role="status">Search stopped for <strong>{job.input.query}</strong>.</p>}
              {job?.status === "failed" && action?.kind !== "resume" && (
                <div className="notice warning discovery-notice">
                  <p role="alert">{quotaExhausted ? "You’ve reached your daily search limit." : job.errorCode === "discovery_attempt_expired" ?
                    "Search took too long to finish." : searchesCrossref(job.input) ?
                      "OpenAlex and Crossref couldn’t complete the search." : "OpenAlex couldn’t complete the search."}</p>
                  <p>Search for <strong>{job.input.query}</strong></p>
                  <p className="discovery-reference">Support reference {job.id}</p>
                  {quotaExhausted ? <p>The search limit resets at midnight UTC. You can still use your saved sources.</p> : job.retryable
                    ? <button className="button secondary" type="button" onClick={discovery.retry}>Retry search</button>
                    : <p>All three attempts were used. Start a new search when you’re ready.</p>}
                  {canSearchWithCrossref && <>
                    <p>You can also send your current search terms to Crossref.</p>
                    <button className="button secondary" type="button" onClick={() => startSearch(searchWithCrossref)}>
                      Search with OpenAlex and Crossref
                    </button>
                  </>}
                </div>
              )}
            </>
          )}
        </>
      )}
      {tab === "matrix" ? <LiteratureMatrix projectId={projectId} sources={saved}
        suggestionsAvailable={matrixAvailable} onOpenLibrary={() => setTab("find")} />
        : tab === "evidence" ? <EvidenceSearch projectId={projectId} meaningAvailable={meaningAvailable} synthesisAvailable={synthesisAvailable} /> : <div className="split">
        <div className="source-list">
          {tab === "find" && coverage && !previousResults && (
            <div className={"notice" + (coverageLimited ? " warning" : "")} role="status">
              <p>
                {coverage.openalex === "searched" ? "OpenAlex searched" : "OpenAlex unavailable"}
                {coverage.crossref === "searched" ? " · Crossref searched" : coverage.crossref === "unavailable" ?
                  " · Crossref unavailable" : coverage.crossref === "abstract-filter" ? " · Crossref skipped for the abstract filter" : ""}
                {lastSuccess && hasOpenAlexOnlyFilters(lastSuccess.input) && " · OpenAlex-only filters"}
              </p>
              {coverageLimited && <p>Results from the provider that responded are shown. Search again to check both providers.</p>}
            </div>
          )}
          {tab === "saved" && saved.length > 0 && <section className="panel detail-panel form-stack" aria-label="Filter saved sources">
            <label className="field">Search saved sources
              <input type="search" ref={libraryInput} value={libraryQuery} maxLength={300}
                placeholder="Title, author, DOI, journal or year" onChange={e => setLibraryQuery(e.target.value)} />
            </label>
            <div className="workspace-filters">
              <label className="field">Verification
                <select value={verification} onChange={e => setVerification(e.target.value)}>
                  <option value="">All records</option>
                  {Object.entries(verificationLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  <option value="manual">User supplied</option>
                </select>
              </label>
              <label className="field">Abstract
                <select value={abstract} onChange={e => setAbstract(e.target.value)}>
                  <option value="">Any availability</option>
                  <option value="yes">With abstract</option>
                  <option value="no">Without abstract</option>
                </select>
              </label>
            </div>
            <div className="heading-actions">
              <span role="status">{sourceList?.length ?? 0} of {saved.length} loaded sources</span>
              <button type="button" className="text-button inline-link" onClick={clearLibraryFilters}>Clear filters</button>
            </div>
          </section>}
          {tab !== "saved" && <p className={sourceList?.length ? "result-count" : "sr-only"} role="status" aria-atomic="true">
            {sourceList?.length ? <>
                {previousResults ? `Previous results · ${sourceList.length}` : `${sourceList.length} found`}
                {" "}{sourceList.length === 1 ? "source" : "sources"}
                {tab === "find" && <> for <strong>{lastSuccess?.input.query}</strong>{resultScope && ` · ${resultScope}`}</>}
            </> : tab === "find" && lastSuccess && showEmpty ? `No sources found for ${lastSuccess.input.query}.` : null}
          </p>}
          {sourceList?.length ? (
              <ul>
                {sourceList.map((source) => (
                  <li className="panel source-card" key={resultKey(source)}>
                    <span className="tile-icon"><BookOpen aria-hidden="true" size={20} /></span>
                    <div><h2>{source.title}</h2><p>{metadata(source)}</p>
                      <div className="badges"><AccessBadge abstract={source.abstract} />
                        {source.provider !== "manual" && <span className="badge neutral">
                          {source.crossrefMatch ? "OpenAlex and Crossref" : source.provider === "crossref" ? "Crossref" : "OpenAlex"}
                        </span>}
                        {source.provider === "manual" ? <UserSuppliedBadge /> :
                          "verification" in source && <VerificationBadge status={(source as SavedSource).verification} />}
                      </div>
                    </div>
                    <button className="button secondary" type="button" id={resultControlPrefix + "-" + resultKey(source)}
                      aria-label={`Review source ${source.title}`} onClick={(event) => {
                        reviewOpener.current = event.currentTarget.id;
                        review(source);
                      }}>
                      Review source <ArrowRight aria-hidden="true" size={16} />
                    </button>
                  </li>
                ))}
              </ul>
          ) : showEmpty && (
            <div className="panel empty-panel">
              <span className="tile-icon"><BookOpen size={23} aria-hidden="true" /></span>
              <h2>{tab === "saved" ? saved.length ? "No saved sources match" : "No saved sources yet" : lastSuccess ?
                coverageLimited ? "No matches from the provider that responded" : "No matching records" : "Search your research topic"}</h2>
              <p>{tab === "saved" ? saved.length ? "Try a shorter search or clear the filters." : "Sources you save appear here." : lastSuccess ? <>Edit your search terms for <strong>{lastSuccess.input.query}</strong> or remove a filter.</> : "Use keywords and a place to explore the literature. Check what you can read before saving a source."}</p>
            </div>
          )}
        </div>
        {tab === "find" && <aside className="panel etta-desktop"><EttaHeading />{ettaBody}</aside>}
      </div>}
      {ettaOpen && <Modal title={<><EttaAvatar size={32} />Ask Etta</>} onClose={() => setEttaOpen(false)}>{ettaBody}</Modal>}
      {addSource && <AddSourceDialog mode={addSource} projectId={projectId} onClose={() => setAddSource(null)}
        onSaved={(source) => { setAddSource(null); setTab("saved"); showSaved(source); }} />}
    </section>
  );
}
