"use client";

import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import type { CitationOption } from "@/lib/citations";
import { compareRevisionLines, revisionLines, type DraftRevision, type RevisionSummary } from "@/lib/revision-model";
import type { CitationStyle } from "@/lib/workflow";

type RevisionPage = { revisions: RevisionSummary[]; next: number | null };
type RevisionResponse = { revision: DraftRevision };
type Comparison = { selected: DraftRevision; current: DraftRevision };

const labels = { initial: "Starting draft", manual: "Saved by you", autosave: "Autosave", restored: "Restored" };
const number = (version: number) => version + 1;
const date = (created: string) => new Date(created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const messageFor = (error: unknown) => error instanceof Error ? error.message : "Couldn’t load revisions.";

export function RevisionHistory({ projectId, savedVersion, canRestore, citations, onRestore, onClose, onExport }: {
  projectId: string;
  savedVersion: number;
  canRestore: boolean;
  citations: Record<CitationStyle, Map<string, CitationOption>>;
  onRestore: (revision: DraftRevision) => void;
  onClose: () => void;
  onExport: (version: number) => void;
}) {
  const url = "/api/projects/" + projectId + "/revisions";
  const [page, setPage] = useState<RevisionPage>();
  const [selected, setSelected] = useState<number>();
  const [comparison, setComparison] = useState<Comparison>();
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const pagination = useRef<AbortController | null>(null);
  const restoreAttempt = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<RevisionPage>(url, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setPage(result);
          setSelected(result.revisions[1]?.version ?? result.revisions[0]?.version);
        }
      }).catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(messageFor(failure));
      });
    return () => { controller.abort(); pagination.current?.abort(); };
  }, [url, savedVersion, refresh]);

  const current = page?.revisions[0]?.version;
  useEffect(() => {
    if (current === undefined || selected === undefined) return;
    const controller = new AbortController();
    const load = (version: number) =>
      requestJson<RevisionResponse>(url + "?version=" + version, { signal: controller.signal });
    const base = load(current);
    void Promise.all([selected === current ? base : load(selected), base])
      .then(([older, latest]) => {
        if (!controller.signal.aborted) setComparison({ selected: older.revision, current: latest.revision });
      }).catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(messageFor(failure));
      });
    return () => controller.abort();
  }, [url, current, selected, refresh]);

  async function loadEarlier() {
    if (pagination.current || page?.next === null || page?.next === undefined) return;
    const controller = new AbortController();
    pagination.current = controller;
    setLoadingEarlier(true);
    setError("");
    try {
      const earlier = await requestJson<RevisionPage>(url + "?before=" + page.next, { signal: controller.signal });
      if (!controller.signal.aborted) setPage((current) =>
        current ? { revisions: [...current.revisions, ...earlier.revisions], next: earlier.next } : earlier);
    } catch (error) {
      if (!controller.signal.aborted) setError(messageFor(error));
    } finally {
      pagination.current = null;
      setLoadingEarlier(false);
    }
  }

  const available = comparison?.selected.version === selected && comparison?.current.version === current ? comparison : undefined;
  const canConfirm = canRestore && current === savedVersion && available && selected !== undefined && selected !== current;

  async function restore() {
    if (!canConfirm || selected === undefined || restoring) return;
    const key = savedVersion + ":" + selected;
    if (restoreAttempt.current?.key !== key) restoreAttempt.current = { key, id: crypto.randomUUID() };
    setRestoring(true);
    setError("");
    try {
      const result = await requestJson<RevisionResponse>(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: savedVersion, restoreVersion: selected, operationId: restoreAttempt.current.id }),
        signal: AbortSignal.timeout(20_000),
      });
      onRestore(result.revision);
      onClose();
    } catch (error) {
      setError(messageFor(error));
    } finally {
      setRestoring(false);
    }
  }

  const oldLines = available ? revisionLines(available.selected.document, citations[available.selected.citation_style]) : [];
  const latestLines = available ? revisionLines(available.current.document, citations[available.current.citation_style]) : [];
  const { removed, added } = compareRevisionLines(oldLines, latestLines);

  return <Modal title="Revision history" onClose={onClose} dismissible={!restoring}>
    {error && <p className="notice warning" role="alert">{error}{" "}
      <button className="text-button inline-link" type="button" onClick={() => {
        setConfirm(false); setError(""); setRefresh((value) => value + 1);
      }}>Refresh history</button></p>}
    {!page && !error && <p role="status">Loading revisions…</p>}
    {page && <div className="revision-history-grid">
      <nav aria-label="Saved revisions">
        <ul>{page.revisions.map((entry) => <li key={entry.version}>
          <button type="button" className="text-button revision-entry" disabled={restoring} aria-pressed={entry.version === selected}
            onClick={() => { setSelected(entry.version); setConfirm(false); setError(""); }}>
            <strong>Revision {number(entry.version)}{entry.version === current && " · Current"}</strong>
            <small>{entry.import_id ? "Manuscript import" : entry.suggestion
              ? entry.suggestion.edited ? "Etta suggestion edited by you" : "Etta suggestion applied by you"
              : entry.restored_from === null
              ? labels[entry.origin] : "Restored from revision " + number(entry.restored_from)}</small>
            <time dateTime={entry.created_at}>{date(entry.created_at)}</time>
          </button>
        </li>)}</ul>
        {page.next !== null && <button className="button secondary" type="button" onClick={() => void loadEarlier()}
          disabled={loadingEarlier || restoring}>{loadingEarlier ? "Loading…" : "Earlier revisions"}</button>}
      </nav>
      <section aria-label="Revision comparison">
        {!available && !error && <p role="status">Loading comparison…</p>}
        {available && <button className="button secondary" type="button" disabled={restoring}
          onClick={() => onExport(available.selected.version)}>Export this revision</button>}
        {available?.selected.import_id && <p>
          <a className="inline-link" href={"/api/projects/" + projectId + "/imports/" + available.selected.import_id + "?download=1"} download>
            Download original manuscript
          </a>
        </p>}
        {selected !== current && (!canRestore || current !== savedVersion) &&
          <p>Open the latest saved draft and save any pending edits to restore an earlier revision.</p>}
        {canConfirm && !confirm && <button className="button secondary" type="button" onClick={() => setConfirm(true)}>Restore as new revision</button>}
        {canConfirm && confirm && <div className="notice warning">
          <p>Restore revision {number(selected)} as a new revision? Both saved revisions stay in history.</p>
          <div className="dialog-actions">
            <button className="button secondary" type="button" disabled={restoring} onClick={() => setConfirm(false)}>Cancel</button>
            <button className="button primary" type="button" disabled={restoring} onClick={() => void restore()}>
              {restoring ? "Restoring…" : "Confirm restore"}
            </button>
          </div>
        </div>}
        {available && <div className="revision-comparison">
          <article className="panel">
            <h3>Revision {number(available.selected.version)}</h3>
            {oldLines.map((line, index) => <p key={index}>{removed.has(index) ? <del>{line}</del> : line}</p>)}
          </article>
          <article className="panel">
            <h3>Current · Revision {number(available.current.version)}</h3>
            {latestLines.map((line, index) => <p key={index}>{added.has(index) ? <ins>{line}</ins> : line}</p>)}
          </article>
        </div>}
      </section>
    </div>}
  </Modal>;
}
