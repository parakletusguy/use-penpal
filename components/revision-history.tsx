"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import type { CitationOption } from "@/lib/citations";
import { compareRevisions, type DraftRevision, type RevisionSummary } from "@/lib/revision-model";
import { citationStyleLabels, type CitationStyle } from "@/lib/workflow";

type RevisionPage = { revisions: RevisionSummary[]; next: number | null };
type RevisionResponse = { revision: DraftRevision };
type Comparison = { selected: DraftRevision; current: DraftRevision };

const labels = { initial: "Starting draft", manual: "Saved by you", autosave: "Autosave", restored: "Restored" };
const number = (version: number) => version + 1;
const date = (created: string) => new Date(created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const messageFor = (error: unknown) => error instanceof Error ? error.message : "Couldn’t load revisions.";

function describeComparison({ selected, current }: Comparison, added: number, removed: number) {
  if (selected.version === current.version) return `Revision ${number(current.version)} is the current draft.`;
  const changes = added || removed
    ? `${added} ${added === 1 ? "addition" : "additions"}, ${removed} ${removed === 1 ? "removal" : "removals"}.`
    : "No text changes.";
  const style = selected.citation_style === current.citation_style ? ""
    : " Citation style changed from " + citationStyleLabels[selected.citation_style] + " to " + citationStyleLabels[current.citation_style] + ".";
  return `From revision ${number(selected.version)} to current revision ${number(current.version)}. ${changes}${style}`;
}

export function RevisionHistory({ projectId, savedVersion, canRestore, citations, onRestore, onClose, onExport }: {
  projectId: string;
  savedVersion: number;
  canRestore: boolean;
  citations: Record<CitationStyle, CitationOption[]>;
  onRestore: (revision: DraftRevision) => void;
  onClose: () => void;
  onExport: (version: number) => void;
}) {
  const url = "/api/projects/" + projectId + "/revisions";
  const [page, setPage] = useState<RevisionPage>();
  const [selected, setSelected] = useState<number>();
  const [comparison, setComparison] = useState<Comparison>();
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<{ selected: number; current: number }>();
  const promptId = useId();
  const restoreAction = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const pagination = useRef<AbortController | null>(null);
  const restoreAttempt = useRef<{ key: string; id: string; pending: boolean } | null>(null);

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

  const confirming = canConfirm && confirmation?.selected === selected && confirmation.current === current;

  useLayoutEffect(() => {
    // Only move focus after the researcher opens or cancels the prompt.
    if (moveFocus.current) restoreAction.current?.focus();
    moveFocus.current = false;
  }, [confirming]);

  async function restore() {
    if (!confirming || restoring || restoreAttempt.current?.pending) return;
    const key = savedVersion + ":" + selected;
    if (restoreAttempt.current?.key !== key) restoreAttempt.current = { key, id: crypto.randomUUID(), pending: false };
    const attempt = restoreAttempt.current;
    attempt.pending = true;
    setRestoring(true);
    setError("");
    try {
      const result = await requestJson<RevisionResponse>(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: savedVersion, restoreVersion: selected, operationId: attempt.id }),
        signal: AbortSignal.timeout(20_000),
      });
      onRestore(result.revision);
      onClose();
    } catch (error) {
      setError(messageFor(error));
    } finally {
      attempt.pending = false;
      setRestoring(false);
    }
  }

  const selectedEntry = page?.revisions.find(entry => entry.version === selected);
  const diff = available && compareRevisions(available.selected, available.current, citations);

  const errorNotice = error && <p className="notice warning" role="alert">{error}{" "}
    <button className="text-button inline-link" type="button" onClick={() => {
      setConfirmation(undefined); setError(""); setRefresh((value) => value + 1);
    }}>Refresh history</button></p>;

  return <Modal title="Revision history" onClose={onClose} dismissible={!restoring}>
    {!confirming && errorNotice}
    {!page && !error && <p role="status">Loading revisions…</p>}
    {page && <div className="revision-history-grid">
      <nav aria-label="Saved revisions">
        <ul>{page.revisions.map((entry) => <li key={entry.version}>
          <button type="button" className="text-button revision-entry" disabled={restoring} aria-pressed={entry.version === selected}
            onClick={() => { setSelected(entry.version); setConfirmation(undefined); setError(""); }}>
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
        <p className="profile-field-note" role="status" aria-atomic="true">
          {available && diff ? describeComparison(available, diff.added.size, diff.removed.size) : !error && "Loading comparison…"}
        </p>
        {selectedEntry && <button className="button secondary" type="button" disabled={restoring}
          onClick={() => onExport(selectedEntry.version)}>Export this revision</button>}
        {selectedEntry?.import_id && <p>
          <a className="inline-link" href={"/api/projects/" + projectId + "/imports/" + selectedEntry.import_id + "?download=1"} download>
            Download original manuscript
          </a>
        </p>}
        {selected !== current && (!canRestore || current !== savedVersion) &&
          <p>Open the latest saved draft and save any pending edits to restore an earlier revision.</p>}
        {canConfirm && !confirming && <button ref={restoreAction} className="button secondary" type="button" onClick={() => {
          moveFocus.current = true;
          setConfirmation({ selected, current });
        }}>Restore as new revision</button>}
        {confirming && <div className="notice warning" role="group" aria-label="Restore confirmation">
          <p id={promptId}>Restore revision {number(selected)} as a new revision? Both saved revisions stay in history.</p>
          {errorNotice}
          <div className="dialog-actions">
            <button ref={restoreAction} className="button secondary" type="button" aria-describedby={promptId} disabled={restoring}
              onClick={() => { moveFocus.current = true; setConfirmation(undefined); }}>Cancel</button>
            <button className="button primary" type="button" aria-describedby={promptId} aria-disabled={restoring} onClick={() => void restore()}>
              {restoring ? "Restoring…" : "Confirm restore"}
            </button>
          </div>
        </div>}
        {available && diff && <div className="revision-comparison">
          <article className="panel">
            <h3>Revision {number(available.selected.version)}</h3>
            {diff.oldLines.map((line, index) => <p key={index}>{diff.removed.has(index) ? <del>{line}</del> : line}</p>)}
          </article>
          <article className="panel">
            <h3>Current · Revision {number(available.current.version)}</h3>
            {diff.latestLines.map((line, index) => <p key={index}>{diff.added.has(index) ? <ins>{line}</ins> : line}</p>)}
          </article>
        </div>}
      </section>
    </div>}
  </Modal>;
}
