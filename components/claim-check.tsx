"use client";

import { useEttaUsage } from "@/components/etta-usage";
import { CompareClaim } from "@/components/compare-claim";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type Ref } from "react";
import { findRecheck } from "@/lib/review-model";
import type { RequiredCheck } from "@/lib/claim-reassessment";
import type { CitationOption } from "@/lib/citation-labels";
import type { RunListener } from "@/lib/etta-receipt";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { claimAccessLabels, confirmClaimReview, matchesClaimResponse, claimConsent, metadataOnlyConsent, claimLabels, claimStatuses, indexClaimParagraphs, locateClaim, markFootnotes, validClaimText,
  type ClaimAssessment, type ClaimSpan, type ClaimStatus, type PendingReassessment } from "@/lib/claims";
import { passagePath, sourcePath, type Draft, type EvidenceResult } from "@/lib/workflow";
import { Modal } from "@/components/primitives";
import { ClaimPublicationStatus } from "@/components/publication-status";
import type { PublicationStatus } from "@/lib/publication-status";

export type SelectedClaim = { text: string; span: ClaimSpan; sourceIds: string[]; sectionId: string | null; version: number };
type Citation = Pick<CitationOption, "id" | "title" | "inline" | "bibliography" | "status">;
type ClaimSource = { id: string; doi: string | null; publicationStatus?: PublicationStatus };

function hasAssessment(entry: ClaimAssessment) {
  return Boolean(entry.model) && entry.evidence_access !== "metadata-only" && entry.status !== "not-assessed";
}

// Use the same identifying details in the picker, comparison, history and reassessment links.
function claimCitations(catalog: Citation[], sources: ClaimSource[]) {
  const key = (title: string) => title.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
  const counts = new Map<string, number>();
  for (const { title } of catalog) {
    const name = key(title);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const positions = new Map<string, number>();
  const dois = new Map(sources.map(source => [source.id, source.doi]));
  return catalog.map(item => {
    const name = key(item.title);
    const total = counts.get(name) ?? 1;
    if (total === 1) return { ...item, detail: "" };
    const position = (positions.get(name) ?? 0) + 1;
    positions.set(name, position);
    const doi = dois.get(item.id)?.trim();
    if (!doi) {
      // Manual references can share both title and author-year label.
      const detail = "Title match " + position + " of " + total + " · " + (item.bibliography || item.title);
      return { ...item, detail, title: detail };
    }
    const detail = item.inline + " · DOI " + doi;
    return { ...item, detail, title: detail + " · " + item.title };
  });
}

function post<T>(path: string, input: object, signal: AbortSignal, onRun?: RunListener) {
  return requestJson<T>(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal,
  }, onRun);
}

type ClaimIndex = ReturnType<typeof indexClaimParagraphs>;
type JumpToClaim = (span: ClaimSpan) => void;

function ClaimPosition({ index, assessment, currentVersion, onJump }: {
  index: ClaimIndex; assessment: ClaimAssessment; currentVersion: number | null; onJump: JumpToClaim;
}) {
  const [occurrence, setOccurrence] = useState(0);
  const match = useMemo(() => locateClaim(index, assessment, currentVersion, occurrence),
    [index, assessment, currentVersion, occurrence]);
  if (!match) return <p className="notice warning">Couldn’t locate the saved wording in this draft. Select the revised claim to check its support.</p>;

  const { span, count, cited } = match;
  const { text, footnoteOffsets } = index[span.paragraph];
  const context = (from: number, to: number) =>
    markFootnotes(text.slice(from, to), footnoteOffsets, from).replaceAll("\uFFFC", " [citation] ");
  const earlier = assessment.draft_version !== currentVersion;
  return <div>
    <div role="status" aria-atomic="true">
      {earlier && <div className="notice">
        <strong>In this draft · Paragraph {span.paragraph + 1}{count > 1 && " · Match " + (occurrence + 1) + " of " + count}</strong>
        <p>{span.from > 48 && "…"}{context(Math.max(span.from - 48, 0), span.from)}
          <strong>{assessment.claim}</strong>{context(span.to, span.to + 48)}{text.length > span.to + 48 && "…"}</p>
      </div>}
      {!cited && <p className="notice warning">{hasAssessment(assessment)
        ? "This paragraph does not cite the checked source." : "This paragraph does not cite the saved source."}</p>}
    </div>
    <div className="citation-audit-actions">
      {count > 1 && <>
        <button type="button" className="text-button" aria-disabled={occurrence === 0}
          onClick={() => { if (occurrence > 0) setOccurrence(occurrence - 1); }}>Previous match</button>
        <button type="button" className="text-button" aria-disabled={occurrence === count - 1}
          onClick={() => { if (occurrence < count - 1) setOccurrence(occurrence + 1); }}>Next match</button>
      </>}
      <button type="button" className="text-button inline-link" onClick={() => onJump(span)}>
        Select wording in paragraph {span.paragraph + 1}
        {count > 1 && <span className="sr-only">, match {occurrence + 1} of {count}</span>}
      </button>
    </div>
  </div>;
}

function AssessmentDetails({ path, projectId, assessment, title, currentVersion, status, onReviewed, index, onJump, onEditing }: {
  onEditing: (id: string | null) => void;
  path: string; projectId: string; assessment: ClaimAssessment; title: string; currentVersion: number | null;
  index: ClaimIndex | null; onJump: JumpToClaim;
  status?: PublicationStatus;
  onReviewed: (entry: ClaimAssessment) => void;
}) {
  const id = useId();
  const [correcting, setCorrecting] = useState(false);
  const [review, setReview] = useState<ClaimStatus | "">(assessment.reviewer_status ?? "");
  const decision = useRef<HTMLSelectElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  function editReview(open: boolean) {
    setError("");
    setCorrecting(open);
    onEditing(open ? assessment.id : null);
    requestAnimationFrame(() => (open ? decision : reviewButton).current?.focus());
  }
  const [note, setNote] = useState(assessment.reviewer_note ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || !review || !note.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError("");
    try {
      let saved = null;
      try {
        const response = await post<{ assessment: unknown }>(path, {
          action: "review", id: assessment.id, version: assessment.review_version, status: review, note,
        }, AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]));
        saved = confirmClaimReview(assessment, review, note, response.assessment);
      } catch (failure) {
        if (failure instanceof ProjectRequestError && failure.status >= 400 && failure.status < 500 &&
            failure.status !== 409) throw failure;
      }
      if (!saved && !controller.signal.aborted) {
        // Never repeat the write. A concurrent edit must not dismiss the local note.
        const panel = await requestJson<{ assessments: ClaimAssessment[] }>(path, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        }).catch(() => null);
        const match = Array.isArray(panel?.assessments) && panel.assessments.find(item => item?.id === assessment.id);
        saved = confirmClaimReview(assessment, review, note, match);
      }
      if (!controller.signal.aborted) {
        if (!saved) {
          setError("We couldn’t confirm this review. Copy your note before reopening saved checks to compare the latest decision.");
          return;
        }
        setNote(saved.reviewer_note);
        onReviewed(saved);
        editReview(false);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not save the review.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const assessed = hasAssessment(assessment);
  const source = assessment.text_id && assessment.passage_no
    ? passagePath(projectId, { source_id: assessment.source_id, text_id: assessment.text_id, passage_no: assessment.passage_no })
    : sourcePath(projectId, assessment.source_id);

  return <article className="panel detail-panel claim-assessment">
    <h3>{title}</h3>
    <p>Revision {assessment.draft_version + 1} · Paragraph {assessment.paragraph_no + 1}</p>
    {assessment.draft_version !== currentVersion && <p className="badge warning">{assessed
      ? "Checked on revision " + (assessment.draft_version + 1) + " only"
      : "Saved on revision " + (assessment.draft_version + 1)}</p>}
    <blockquote className="supplied-text-body">{assessment.claim}</blockquote>
    <div className="badges">
      <span className={"badge " + (!assessed ? "neutral" : assessment.status === "supported" ? "success" : "warning")}>
        {assessed ? "Etta assessment · " + claimLabels[assessment.status] : "Saved as not assessed"}
      </span>
      <span className="badge neutral">{claimAccessLabels[assessment.evidence_access]}</span>
    </div>
    <p>{assessment.rationale}</p>
    {index && !correcting && <ClaimPosition index={index} assessment={assessment} currentVersion={currentVersion} onJump={onJump} />}
    {!correcting && <ClaimPublicationStatus projectId={projectId} sourceId={assessment.source_id} status={status} />}
    {assessment.excerpt && <blockquote className="supplied-text-body">{assessment.excerpt}</blockquote>}
    {!correcting && <Link className="inline-link" href={source}>{assessment.text_id ? "Open passage in source" : "Open saved source"}</Link>}
    {assessment.reviewer_status && <div className="notice">
      <p><strong>Researcher review · {claimLabels[assessment.reviewer_status]}</strong></p>
      <p>{assessment.reviewer_note}</p>
    </div>}
    {correcting ? <form className="form-stack claim-review-form" onSubmit={(event) => void save(event)}>
      <div className="field">
        <label htmlFor={id + "-status"}>Review status</label>
        <select id={id + "-status"} ref={decision} required disabled={pending} value={review} onChange={(event) => setReview(event.target.value as ClaimStatus)}>
          <option value="" disabled>Choose your assessment</option>
          {claimStatuses.filter((value) => assessment.evidence_access !== "metadata-only" || value === "unsupported" || value === "not-assessed")
            .map((value) => <option key={value} value={value}>{claimLabels[value]}</option>)}
        </select>
      </div>
      <label className="field">Reason for your review
        <textarea required maxLength={500} rows={3} disabled={pending} value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      {error && <p className="notice warning" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button className="button secondary" type="button" disabled={pending} onClick={() => {
          setNote(assessment.reviewer_note ?? "");
          setReview(assessment.reviewer_status ?? "");
          editReview(false);
        }}>Cancel review</button>
        <button className="button primary" type="submit" aria-disabled={pending} disabled={!review || !note.trim()}>{pending ? "Saving…" : "Save review"}</button>
      </div>
    </form> : <button type="button" ref={reviewButton} className="button secondary" onClick={() => editReview(true)}>
      {assessed ? "Review assessment" : "Review claim"}</button>}
  </article>;
}

function ReassessmentCard({ entry, index, currentVersion, citation, projectId, onJump, onStart, linkedHeading, saved }: {
  saved?: ClaimAssessment;
  linkedHeading?: Ref<HTMLHeadingElement>;
  entry: PendingReassessment; index: ClaimIndex | null; currentVersion: number | null; citation?: Citation;
  projectId: string; onJump: JumpToClaim; onStart?: (entry: PendingReassessment, span: ClaimSpan, saved?: ClaimAssessment) => void;
}) {
  const span = { paragraph: entry.paragraph_no, from: entry.span_start, to: entry.span_end };
  const checkable = validClaimText(entry.claim);
  const paragraph = index?.[span.paragraph];
  const matches = entry.draft_version === currentVersion && paragraph?.sources.has(entry.source_id)
    && span.from >= 0 && span.to <= paragraph.text.length && paragraph.text.slice(span.from, span.to).trim() === entry.claim;
  const context = (from: number, to: number) => paragraph
    ? markFootnotes(paragraph.text.slice(from, to), paragraph.footnoteOffsets, from).replaceAll("\uFFFC", " [citation] ") : "";
  return <article className="panel detail-panel claim-assessment">
    <h4 ref={linkedHeading} tabIndex={linkedHeading ? -1 : undefined}>
      {linkedHeading && <>From manuscript review · Paragraph {span.paragraph + 1}<br /></>}{citation?.title ?? "Saved source"}
    </h4>
    <p>Revision {entry.draft_version + 1} · Paragraph {span.paragraph + 1}</p>
    <blockquote className="supplied-text-body">{matches && paragraph
      ? <>{span.from > 48 && "…"}{context(Math.max(0, span.from - 48), span.from)}
        <strong>{entry.claim}</strong>{context(span.to, span.to + 48)}{paragraph.text.length > span.to + 48 && "…"}</>
      : entry.claim}</blockquote>
    {matches && saved
      ? <p>A replacement assessment is waiting for your review. You can read it and record a decision without another request to Etta.</p>
      : entry.requires_reviewer && <p>A researcher must review the new assessment and confirm support.</p>}
    {!matches && <p className="notice warning">{currentVersion === null
      ? "Save your edits and reopen Saved claim checks."
      : "The saved wording or citation changed. Reload the draft before checking this claim."}</p>}
    {matches && !checkable && <p className="notice warning">The spacing changed the length of this claim.
      Edit the passage to keep it between 8 and 600 characters, save it and reopen the claim checks.</p>}
    {matches && !citation && <p className="notice warning">Check the cited source in your library before trying again.</p>}
    <div className="citation-audit-actions">
      {matches && saved && <button type="button" className="button primary" disabled={!onStart}
        onClick={() => onStart?.(entry, span, saved)}>Open saved assessment<span className="sr-only"> in paragraph {span.paragraph + 1} for {citation?.title ?? "this source"}</span></button>}
      {matches && citation && checkable && <button type="button" className="button secondary" disabled={!onStart}
        onClick={() => onStart?.(entry, span)}>Recheck this wording<span className="sr-only"> in paragraph {span.paragraph + 1} with {citation.title}</span></button>}
      {matches && <button type="button" className="text-button inline-link" onClick={() => onJump(span)}>
        Select wording in paragraph {span.paragraph + 1}</button>}
      <Link className="inline-link" href={sourcePath(projectId, entry.source_id)}>Open source to attach evidence</Link>
    </div>
  </article>;
}

export function ClaimCheck({ projectId, selected: initialSelection, citations: catalog, sources, abstractSourceIds, claimsAvailable, currentVersion, draft, target, onJump, onClose }: {
  target?: string;
  projectId: string; selected: SelectedClaim | null; citations: Citation[]; currentVersion: number | null; onClose: () => void;
  draft?: Draft; onJump: JumpToClaim;
  abstractSourceIds: string[]; claimsAvailable: boolean;
  sources: ClaimSource[];
}) {
  const path = "/api/projects/" + projectId + "/claims";
  const citations = useMemo(() => claimCitations(catalog, sources), [catalog, sources]);
  const index = useMemo(() => draft ? indexClaimParagraphs(draft) : null, [draft]);
  const sourceInput = useId();
  const dialogTitle = useRef<HTMLSpanElement>(null);
  const linkedHeading = useRef<HTMLHeadingElement>(null);
  const selectedEvidence = useRef<HTMLDivElement | null>(null);
  const searchInput = useRef<HTMLInputElement | null>(null);
  const [usage, recordUsage] = useEttaUsage();
  const [recheck, setRecheck] = useState<SelectedClaim | null>(null);
  const selected = recheck ?? initialSelection;
  const [sourceId, setSourceId] = useState(selected?.sourceIds[0] ?? "");
  const [comparing, setComparing] = useState(false);
  const [unsavedNote, setUnsavedNote] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const compare = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [passages, setPassages] = useState<EvidenceResult[] | null>(null);
  const [passage, setPassage] = useState<EvidenceResult | null>(null);
  const [assessments, setAssessments] = useState<ClaimAssessment[] | null>(null);
  const [latest, setLatest] = useState<ClaimAssessment | null>(null);
  const [reassessments, setReassessments] = useState<RequiredCheck[]>([]);
  const [loading, setLoading] = useState(!initialSelection);
  const [requested, setRequested] = useState(target);
  const [loadError, setLoadError] = useState("");
  const [pending, setPending] = useState<"find" | "assess" | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const active = useRef<AbortController | null>(null);
  const last = useRef<{ key: string; id: string } | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const lookupButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (uncertain && !pending) lookupButton.current?.focus();
  }, [uncertain, pending]);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (initialSelection && !attempt) return;
    const controller = new AbortController();
    void requestJson<{ assessments: ClaimAssessment[]; reassessments: RequiredCheck[] }>(path, {
      cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then((result) => {
      if (controller.signal.aborted) return;
      setAssessments(result.assessments);
      setReassessments(result.reassessments ?? []);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setLoadError(failure instanceof Error ? failure.message : "Could not load saved claim checks.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [initialSelection, path, attempt]);

  const showTarget = requested && !loading && !loadError && !selected;
  const linked = showTarget ? findRecheck(requested, currentVersion, reassessments) : undefined;
  useEffect(() => {
    if (showTarget) linkedHeading.current?.focus();
  }, [showTarget, linked]);

  function refreshChecks() {
    setLoading(true);
    setLoadError("");
    setAttempt(value => value + 1);
  }

  function startRecheck(entry: PendingReassessment, span: ClaimSpan, saved?: ClaimAssessment) {
    if (!draft || currentVersion !== entry.draft_version || active.current) return;
    let sectionId: string | null = null;
    let paragraph = 0;
    for (const block of draft.content) {
      if (block.type === "sectionHeading") sectionId = block.attrs.id;
      else if (block.type === "paragraph" && paragraph++ === span.paragraph) break;
    }
    setRequested(undefined);
    setSourceId(entry.source_id);
    setRecheck({ text: entry.claim, span, sectionId, sourceIds: [entry.source_id], version: currentVersion });
    setLatest(saved ?? null);
    changeQuery("");
    requestAnimationFrame(() => (saved ? dialogTitle : searchInput).current?.focus());
  }

  const hasAbstract = abstractSourceIds.includes(sourceId);
  const choosing = !passage && Boolean(query.trim());
  const metadataOnly = !passage && !hasAbstract;
  const needsEvidence = Boolean(recheck && metadataOnly);
  const outstanding = selected && reassessments.find(item => item.draft_version === selected.version &&
    item.source_id === sourceId && item.paragraph_no === selected.span.paragraph &&
    item.claim === selected.text && ((item.span_start === selected.span.from && item.span_end === selected.span.to)
      || (latest && item.reviewId === latest.id)));
  const byId = useMemo(() => new Map(assessments?.map(check => [check.id, check])), [assessments]);
  const displayed = selected ? (latest ? [latest] : []) : assessments;

  useEffect(() => {
    if (passage) selectedEvidence.current?.focus();
  }, [passage]);

  function changeQuery(value: string) {
    if (pending === "find") {
      active.current?.abort();
      active.current = null;
      setPending(null);
    }
    setUncertain(false);
    setQuery(value);
    setPassages(null);
    setPassage(null);
    setError("");
    recordUsage(null);
  }

  async function run(operation: "find" | "assess", lookupOnly = false) {
    if (!selected || active.current || (operation === "assess" && (choosing || needsEvidence || (!metadataOnly && !claimsAvailable)))) return;
    if (selected.version !== currentVersion) {
      setError("The draft changed. Save it and reopen the claim before checking again.");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(operation);
    setError("");
    try {
      if (operation === "find") {
        setPassages(null);
        setPassage(null);
        const result = await post<{ passages: EvidenceResult[] }>(path, { action: "find-passage", sourceId, query }, controller.signal);
        if (!controller.signal.aborted) setPassages(result.passages.filter(item => item.source_id === sourceId));
      } else {
        const evidence = passage && { text_id: passage.text_id, passage_no: passage.passage_no };
        const consent = metadataOnly ? metadataOnlyConsent : claimConsent;
        const key = JSON.stringify([selected.version, selected.span, sourceId, evidence, consent]);
        const id = last.current?.key === key ? last.current.id : crypto.randomUUID();
        last.current = { id, key };
        const input = { id, sourceId, draftVersion: selected.version, span: selected.span, passage: evidence, consent } as const;
        let saved: ClaimAssessment | null = null;
        if (!lookupOnly) {
          let stopped = false;
          try {
            const reply = await post<{ assessment: ClaimAssessment }>(path, { ...input, action: "assess" },
              AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]), receipt => {
                stopped = receipt?.state === "not-sent" || receipt?.state === "rejected" || receipt?.state === "limited";
                recordUsage(receipt);
              });
            if (matchesClaimResponse(reply.assessment, input, selected.text)) saved = reply.assessment;
          } catch (fault) {
            if (controller.signal.aborted || stopped || (fault instanceof ProjectRequestError && fault.status >= 400 && fault.status < 500)) {
              throw fault;
            }
          }
        }
        if (!saved && !controller.signal.aborted) {
          // Only read back the original selection. A missing row cannot prove that the provider did no work.
          setRecovering(true);
          const reply = await post<{ assessment: ClaimAssessment | null }>(path, { ...input, action: "lookup" },
            AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])).catch(() => null);
          if (controller.signal.aborted) return;
          if (!reply || !matchesClaimResponse(reply.assessment, input, selected.text)) {
            setUncertain(true);
            setError(metadataOnly ? "We couldn’t confirm that the unassessed claim was saved."
              : "We couldn’t confirm a saved assessment. The original request may have used Etta tokens. Sending again may use more.");
            return;
          }
          saved = reply.assessment;
        }
        if (saved && !controller.signal.aborted) {
          setUncertain(false);
          last.current = null;
          setLatest(saved);
          refreshChecks();
          requestAnimationFrame(() => dialogTitle.current?.focus());
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not check this claim.");
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) { setPending(null); setRecovering(false); }
      }
    }
  }

  const source = citations.find(({ id }) => id === sourceId);
  return <Modal title={<span ref={dialogTitle} tabIndex={-1}>{selected ? "Check claim support" : "Saved claim checks"}</span>}
    onClose={onClose} dismissible={!unsavedNote && !editing}>
    {selected && comparing && source && <CompareClaim projectId={projectId} sourceId={sourceId} title={source.title}
      claim={selected} passage={passage} onClose={onClose} onDirty={setUnsavedNote} onBack={() => {
        setUnsavedNote(false);
        setComparing(false);
        requestAnimationFrame(() => compare.current?.focus());
      }} />}
    {recheck && !comparing && !editing && <div className="citation-audit-actions">
      <button type="button" className="text-button inline-link" disabled={Boolean(pending)} onClick={() => {
        setRecheck(null); setLatest(null); changeQuery("");
        requestAnimationFrame(() => dialogTitle.current?.focus());
      }}>Back to saved checks</button>
    </div>}
    {selected && !comparing && !latest && <div className="form-stack claim-selection">
      {recheck && <p className="notice warning">Rechecking paragraph {recheck.span.paragraph + 1}. Use a replacement passage
        or the saved abstract. A comparison note alone cannot clear the review finding.</p>}
      <blockquote className="supplied-text-body">{selected.text}</blockquote>
      <div className="field">
        <label htmlFor={sourceInput}>Cited source</label>
        <select id={sourceInput} value={sourceId} disabled={Boolean(pending) || Boolean(recheck)} onChange={(event) => {
          setSourceId(event.target.value); changeQuery("");
        }}>
          {citations.filter(({ id }) => selected.sourceIds.includes(id)).map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
        </select>
      </div>
      {source?.detail && <p className="profile-field-note" role="status">{source.detail}</p>}
      {source && <p className="badge neutral">{source.status === "verified" ? "Metadata verified" : "User-supplied reference"}</p>}
      {source && <ClaimPublicationStatus projectId={projectId} sourceId={source.id}
        status={sources.find(({ id }) => id === source.id)?.publicationStatus} />}
      <form className="search-form claim-passage-search" onSubmit={(event) => { event.preventDefault(); void run("find"); }}>
        <label className="field">Find a passage in this source
          <input ref={searchInput} type="search" required minLength={2} maxLength={220} value={query}
            disabled={pending === "assess"} onChange={(event) => changeQuery(event.target.value)} />
        </label>
        <button className="button secondary" type="submit" disabled={Boolean(pending) || query.trim().length < 2}>
          {pending === "find" ? "Finding…" : "Find passage"}
        </button>
      </form>
      {passages && <p role="status">{!passages.length ? "No matching attached passages."
        : `${passages.length} matching ${passages.length === 1 ? "passage" : "passages"}.`}</p>}
      {passages && passages.length > 0 && <ul className="evidence-results">
        {passages.map((item, index) => <li key={item.text_id + ":" + item.passage_no} className="panel detail-panel evidence-result">
          <p>{item.locator} · Passage {item.passage_no}</p>
          <blockquote className="supplied-text-body">{item.body}</blockquote>
          <button type="button" className="button secondary" disabled={Boolean(pending)} onClick={() => {
            setPassage(item); setPassages(null);
          }}>Use passage {item.passage_no}<span className="sr-only"> from {item.locator}, result {index + 1}</span></button>
        </li>)}
      </ul>}
      {passage && <div className="panel detail-panel evidence-result" ref={selectedEvidence} tabIndex={-1}
        role="group" aria-label={`Selected evidence from ${passage.locator}, passage ${passage.passage_no}`}>
        <p><strong>Selected evidence</strong> · {passage.locator} · Passage {passage.passage_no}</p>
        <blockquote className="supplied-text-body">{passage.body}</blockquote>
      </div>}
      {(passage || choosing) && <div><button type="button" className="text-button inline-link" disabled={Boolean(pending)}
        onClick={() => { changeQuery(""); searchInput.current?.focus(); }}>
        {hasAbstract ? "Use source abstract" : passage ? "Remove selected passage" : "Clear search"}
      </button></div>}
      {choosing ? <p>Choose a passage or clear the search before continuing.</p>
        : needsEvidence ? <p>This source has no saved abstract. Find an attached passage above or{" "}
          <Link className="inline-link" href={sourcePath(projectId, sourceId)}>attach replacement text</Link>.</p>
        : metadataOnly ? <p>This source has no saved abstract. Choose a passage or save the claim as unassessed. Saving it sends nothing to OpenAI.</p>
        : !claimsAvailable ? <p>Automated claim checks are unavailable. Compare the evidence yourself or review saved checks.</p>
        : <p>OpenAI will receive the selected claim and {passage ? "the passage shown above" : "the saved source abstract"} for assessment.</p>}
      {!choosing && !metadataOnly && source && <button className="button secondary" type="button" ref={compare}
        disabled={Boolean(pending)} onClick={() => { if (!uncertain) setError(""); setComparing(true); }}>Compare evidence yourself</button>}
      {recovering && <p role="status">{metadataOnly ? "Looking for the saved claim…" : "Looking for the saved check…"}</p>}
      {uncertain && !choosing && <button ref={lookupButton} type="button" className="button secondary"
        aria-disabled={Boolean(pending)} onClick={() => { if (!pending) void run("assess", true); }}>
        {metadataOnly ? "Look for saved claim" : "Look for saved check without resending"}
      </button>}
      <button className="button primary" type="button" disabled={Boolean(pending) || choosing || needsEvidence || !source || (!metadataOnly && !claimsAvailable)} onClick={() => void run("assess")}>
        {recovering ? "Looking for saved claim…" : pending === "assess" ? (metadataOnly ? "Saving…" : "Checking support…")
          : needsEvidence ? "Choose evidence to recheck" : metadataOnly && !choosing ? "Save as not assessed"
          : claimsAvailable ? (uncertain ? "Send claim again" : "Send claim and check support") : "Claim check unavailable"}
      </button>
    </div>}
    {error && <p className="notice warning" role="alert">{error}</p>}
    {!comparing && usage}
    {loading && <p role="status">Loading saved claim checks…</p>}
    {loadError && <div className="notice warning">
      <p role="alert">{loadError} Reassessment status could not be confirmed.</p>
      <button type="button" className="text-button inline-link" onClick={refreshChecks}>Retry loading checks</button>
    </div>}
    {showTarget && !linked && !editing && <div className="notice warning">
      <h3 ref={linkedHeading} tabIndex={-1}>This review link is out of date</h3>
      <p>{currentVersion === null ? "Save your draft and refresh manuscript review." :
        "The draft or its required checks have changed. Refresh manuscript review to see what remains."}</p>
    </div>}
    {!editing && !selected && reassessments.length > 0 && <section aria-label="Required reassessments">
      <h3>Reassessment required</h3>
      <p>The evidence used for these claims was removed. Check each affected passage against new evidence
        or revise the manuscript before verified export.</p>
      {reassessments.map(item => <ReassessmentCard linkedHeading={item === linked ? linkedHeading : undefined}
        key={[item.id, item.paragraph_no, item.span_start, item.span_end].join(":")} entry={item}
        index={index} currentVersion={currentVersion} projectId={projectId} onJump={onJump}
        citation={citations.find(source => source.id === item.source_id)}
        saved={item.reviewId ? byId.get(item.reviewId) : undefined}
        onStart={loading || loadError ? undefined : startRecheck} />)}
    </section>}
    {!selected && !reassessments.length && assessments?.length === 0 && !loading && !loadError && <p>No saved claim checks yet.</p>}
    {!editing && selected && latest && !loading && !loadError && (outstanding
      ? <p className="notice warning" role="status">This wording still needs reassessment.
        {outstanding.reviewId === latest.id
          ? " Read the evidence, choose Review assessment and record your own decision. Mark it Supported only if the evidence justifies it."
          : " Check another passage or revise the claim."}</p>
      : recheck && <p className="notice" role="status">Check saved. Refresh manuscript review to confirm readiness.</p>)}
    {!editing && !selected && Boolean(assessments?.length) && <p className="profile-field-note">
      {index ? (currentVersion === null ? "Locations include your unsaved edits. " : "")
        + "Each entry applies to its original revision. Select wording to inspect it or run a new check."
        : "Locations are unavailable until the current draft can be read."}
    </p>}
    {editing && <p className="profile-field-note" role="status">Save or cancel your review before leaving this check.</p>}
    {displayed?.filter(entry => !editing || editing === entry.id).map((entry) => <AssessmentDetails key={entry.id}
      onEditing={setEditing} projectId={projectId} path={path} assessment={entry}
      index={index} onJump={onJump}
      status={sources.find(({ id }) => id === entry.source_id)?.publicationStatus}
      currentVersion={currentVersion} title={citations.find(({ id }) => id === entry.source_id)?.title ?? "Saved source"}
      onReviewed={(reviewed) => {
        if (selected) setLatest(reviewed);
        setAssessments(previous => previous?.map(item => item.id === reviewed.id ? reviewed : item) ?? [reviewed]);
        refreshChecks();
      }} />)}
    {!editing && selected && latest && <div className="dialog-actions">
      <button className="button secondary" type="button" onClick={() => {
        setLatest(null); changeQuery(""); requestAnimationFrame(() => searchInput.current?.focus());
      }}>Check another passage</button>
      <button className="button primary" type="button" onClick={onClose}>Done</button>
    </div>}
  </Modal>;
}
