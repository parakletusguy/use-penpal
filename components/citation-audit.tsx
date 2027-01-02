"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { requestJson } from "@/lib/api-client";
import {
  auditCitations, citationUseIndex, matchesCitedSource, type AuditSource, type CitationLocation, type DoiCheck,
} from "@/lib/citation-audit";
import { sourcePath, type Draft } from "@/lib/workflow";
import { Modal, UserSuppliedBadge, VerificationBadge } from "@/components/primitives";

type CheckResponse = { checks: DoiCheck[]; checked: number; missing: number; unavailable: number; skipped: number };

function CitedSources({ projectId, index, saved, onJump }: {
  projectId: string; saved: boolean; index: ReturnType<typeof citationUseIndex>; onJump: (location: CitationLocation) => void;
}) {
  const [query, setQuery] = useState("");
  if (!index.size) return <p>There are no citations in this draft.</p>;
  const matches = [...index].filter(([, { source }]) => matchesCitedSource(source, query));
  const count = matches.reduce((sum, [, { locations }]) => sum + locations.length, 0);

  return <section className="picker-filter" aria-label="Cited sources">
    <h3>Cited sources</h3>
    <label className="field picker-filter">Find cited sources by author, DOI or title
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
    </label>
    <p role="status">{matches.length
      ? `${matches.length} ${matches.length === 1 ? "source" : "sources"} · ${count} ${count === 1 ? "citation" : "citations"}`
      : "No cited sources match your search."}</p>
    <ul className="evidence-results">{matches.map(([id, { source, locations }]) => {
      const title = source ? source.title || source.reference?.title || "Untitled source" : "Source missing";
      const authors = source && source.authors.slice(0, 3).join(", ") + (source.authors.length > 3 ? " et al." : "");
      return <li key={id} className="panel detail-panel citation-audit-item">
        <strong>{title}</strong>
        {source && <>
          <p>{[authors, source.year, source.doi ?? source.reference?.DOI].filter(Boolean).join(" · ")}</p>
          <div className="citation-audit-actions">
            {source.provider === "manual" && source.verification === "unresolved"
              ? <UserSuppliedBadge /> : <VerificationBadge status={source.verification} />}
            <Link className="inline-link" href={sourcePath(projectId, id)} prefetch={false} target={saved ? undefined : "_blank"}>
              Open saved source<span className="sr-only"> {title}</span>{!saved && " (new tab)"}
            </Link>
          </div>
        </>}
        <div className="citation-audit-actions">{locations.map(({ section, location }) =>
          <button type="button" key={location.paragraph + ":" + location.offset} className="text-button" style={{ overflowWrap: "anywhere" }}
            onClick={() => onJump(location)}>
            {section && section + " · "}Paragraph {location.paragraph + 1} · Citation{"\u00a0"}{location.ordinal}
            <span className="sr-only"> in {title}</span>
          </button>)}
        </div>
      </li>;
    })}</ul>
  </section>;
}

export function CitationAudit({ projectId, draft, sources, saved, onJump, onClose }: {
  projectId: string; draft: Draft; sources: AuditSource[]; saved: boolean;
  onJump: (location: CitationLocation) => void; onClose: () => void;
}) {
  const path = "/api/projects/" + projectId + "/citation-audit";
  const [checks, setChecks] = useState<DoiCheck[]>([]);
  const [onlineStatus, setOnlineStatus] = useState<CheckResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const cited = useMemo(() => citationUseIndex(draft, sources), [draft, sources]);
  const issues = auditCitations(draft, sources, checks);
  const repairs = issues.filter((issue) => issue.severity !== "info");
  const unused = issues.filter((issue) => issue.severity === "info");
  const citedDois = sources.filter(({ doi, id }) => doi && cited.has(id));
  const withDoi = citedDois.length;
  const savedChecks = new Map(checks.map(check => [check.source_id, check]));
  const covered = citedDois.filter(source => savedChecks.get(source.id)?.doi === source.doi).length;
  const partial = Boolean(onlineStatus && (onlineStatus.unavailable || onlineStatus.skipped));
  const severityLabel = repairs.length === 1 ? "1 item to review" : repairs.length + " items to review";

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<{ checks: DoiCheck[] }>(path, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setChecks(result.checks); })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not load DOI checks.");
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); active.current?.abort(); };
  }, [path]);

  async function refresh() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setRunning(true);
    setOnlineStatus(null);
    setError("");
    try {
      const result = await requestJson<CheckResponse>(path, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
      });
      if (!controller.signal.aborted) { setChecks(result.checks); setOnlineStatus(result); }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not check DOI links.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setRunning(false);
    }
  }

  return <Modal title="Citation audit" onClose={onClose}>
    <p className={repairs.length ? "notice warning" : "notice"} role="status">
      {repairs.length ? severityLabel : "No issues found in the local citation checks."}
    </p>
    {withDoi > 0 && <section className="citation-link-checks" aria-label="DOI resolver checks">
      <p>Check up to eight cited DOIs at a time. Publisher pages and other site links are untested.</p>
      <p role="status">{loading ? "Loading saved DOI checks…" : error
        ? "DOI checks are incomplete. Any results shown are from earlier checks."
        : `Saved checks cover ${covered} of ${withDoi} cited DOIs.`}</p>
      {!saved && <p>Save the draft to check its DOI links.</p>}
      <button type="button" className="button secondary" disabled={!saved || loading || running} onClick={() => void refresh()}>
        {running ? "Checking DOI links…" : "Check DOI links"}
      </button>
      {onlineStatus && <p role="status">
        This check · {onlineStatus.checked - onlineStatus.missing} resolved · {onlineStatus.missing} missing
        {" · "}{onlineStatus.unavailable} unavailable · {onlineStatus.skipped} skipped
        {partial && " Some links were not checked this time. Earlier results may still appear."}
      </p>}
    </section>}
    {error && <p className="notice warning" role="alert">{error}</p>}
    {repairs.length > 0 && <ul className="evidence-results">{repairs.map((issue) => {
      const location = issue.location;
      return <li key={issue.key} className="panel detail-panel citation-audit-item">
        <h3>{issue.title}</h3>
        {location && <p>Paragraph {location.paragraph + 1} · Citation {location.ordinal}</p>}
        {!location && issue.source && <p>{cited.has(issue.source.id) ? "References" : "Saved sources"} · {issue.source.title}</p>}
        <p>{issue.detail}</p><p>{issue.fix}</p>
        <div className="citation-audit-actions">
          {location && <button type="button" className="button secondary" onClick={() => onJump(location)}>Go to citation</button>}
          {issue.source && <Link className="inline-link" href={sourcePath(projectId, issue.source.id)}>Review saved source
            <span className="sr-only"> {issue.source.title}</span></Link>}
          {issue.other && <Link className="inline-link" href={sourcePath(projectId, issue.other.id)}>Compare with {issue.other.title}</Link>}
        </div>
      </li>;
    })}</ul>}
    {unused.length > 0 && <details>
      <summary>{unused.length} unused {unused.length === 1 ? "reference" : "references"} in Saved sources</summary>
      <ul className="evidence-results">{unused.map(({ key, source }) => source &&
        <li key={key}><Link className="inline-link" href={sourcePath(projectId, source.id)}>{source.title}</Link></li>)}</ul>
    </details>}
    <CitedSources projectId={projectId} index={cited} saved={saved} onJump={onJump} />
  </Modal>;
}
