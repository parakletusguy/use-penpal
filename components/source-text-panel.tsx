"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ExternalLink, Plus } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { projectPath, sourceTextRights, type EvidencePassage, type SourceTextSummary } from "@/lib/workflow";
import { Modal } from "@/components/primitives";
import { SourceTextForm } from "@/components/source-text-form";

function SourceTextEntry({ path, entry, passage, onRemove }: {
  path: string;
  entry: SourceTextSummary;
  passage?: EvidencePassage;
  onRemove: () => void;
}) {
  const [body, setBody] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const passageHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (passage) passageHeading.current?.focus();
  }, [passage]);

  async function toggle() {
    if (open || body !== null) {
      setOpen(!open);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setError("");
    setLoading(true);
    try {
      const result = await requestJson<{ entry: { body: string } }>(path + "?text=" + entry.id, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setBody(result.entry.body);
        setOpen(true);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not read source text.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const date = new Date(entry.created_at).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });
  return <li className="supplied-text-entry" id={"text-" + entry.id}>
    <h4 ref={passageHeading} tabIndex={passage ? -1 : undefined}>{entry.locator}</h4>
    <p className="badge teal">{entry.kind === "full-text" ? "Full text supplied" : "Excerpt supplied"}</p>
    <dl className="supplied-text-details">
      <div><dt>Origin</dt><dd>{entry.file_name ?? "Pasted text"} · {date}</dd></div>
      <div><dt>Rights</dt><dd>{sourceTextRights[entry.rights_basis]}{entry.rights_note && " · " + entry.rights_note}</dd></div>
    </dl>
    {entry.origin_url && <a className="inline-link" href={entry.origin_url} target="_blank" rel="noreferrer">
      <ExternalLink size={16} aria-hidden="true" />Open original
    </a>}
    {passage && <div className="evidence-match">
      <h5>Passage {passage.passage_no}</h5>
      <blockquote className="supplied-text-body">{passage.body}</blockquote>
    </div>}
    <div className="supplied-text-actions">
      <button type="button" className="button secondary" onClick={() => void toggle()} disabled={loading}
        aria-controls={"body-" + entry.id} aria-expanded={open}>
        {loading ? "Opening…" : open ? "Hide text" : "Read text"}<span className="sr-only"> {entry.locator}</span>
      </button>
      <button type="button" className="text-button inline-link" onClick={onRemove}>Remove
        <span className="sr-only"> {entry.locator}</span>
      </button>
    </div>
    {error && <p className="notice warning" role="alert">{error}</p>}
    <blockquote className="supplied-text-body" id={"body-" + entry.id} hidden={!open}>{body}</blockquote>
  </li>;
}

export function SourceTextPanel({ projectId, sourceId, linkedPassage }: {
  projectId: string; sourceId: string; linkedPassage?: EvidencePassage | null;
}) {
  const path = "/api/projects/" + projectId + "/sources/" + sourceId + "/text";
  const [texts, setTexts] = useState<SourceTextSummary[] | null>(null);
  const removalWarningId = useId();
  const [notice, setNotice] = useState<"saved" | "removed" | null>(null);
  const [loadError, setLoadError] = useState("");
  const [version, setVersion] = useState(0);
  const [uploadsConfigured, setUploadsConfigured] = useState(false);
  const [attach, setAttach] = useState(false);
  const [remove, setRemove] = useState<SourceTextSummary | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<{ texts: SourceTextSummary[]; uploadsConfigured: boolean }>(path, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setUploadsConfigured(data.uploadsConfigured === true);
        setTexts(data.texts);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "Could not load supplied text.");
      });
    return () => controller.abort();
  }, [path, version]);

  async function removeText() {
    if (!remove || removing) return;
    setRemoving(true);
    setRemoveError("");
    try {
      await requestJson(path + "?text=" + remove.id, { method: "DELETE" });
      setTexts((previous) => previous?.filter((item) => item.id !== remove.id) ?? []);
      setRemove(null);
      setNotice("removed");
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : "Could not remove source text.");
    } finally {
      setRemoving(false);
    }
  }

  return <section className="source-location">
    <h3>Supplied text</h3>
    <div role="status" aria-atomic="true" className={notice ? undefined : "sr-only"}>
      {notice === "saved" && <p>Source text saved.</p>}
      {notice === "removed" && <p className="notice warning">Source text removed. Matrix details remain without their passage links.
        {" "}Attach replacement text here or use the saved abstract. In{" "}
        <Link className="inline-link" href={projectPath(projectId, "write")}>Write</Link>, open Saved claim checks to reassess affected claims.</p>}
    </div>
    {(linkedPassage === null || (linkedPassage && texts && !texts.some((entry) => entry.id === linkedPassage.text_id))) &&
      <p className="notice">This passage is no longer available in the saved source.</p>}
    {loadError ? <>
      <p className="notice warning" role="alert">{loadError}</p>
      <button className="button secondary" type="button" onClick={() => {
        setLoadError(""); setVersion((previous) => previous + 1);
      }}>Retry loading text</button>
    </> : texts === null ? <p role="status">Loading supplied text…</p> : <>
      {texts.length ? <ul className="supplied-text-list">{texts.map((entry) =>
        <SourceTextEntry key={entry.id} path={path} entry={entry}
          passage={linkedPassage?.text_id === entry.id ? linkedPassage : undefined}
          onRemove={() => { setNotice(null); setRemoveError(""); setRemove(entry); }} />,
      )}</ul> : <p>Attach text you have permission to store in this project.</p>}
      <button type="button" className="button secondary" onClick={() => setAttach(true)}>
        <Plus size={18} aria-hidden="true" />Attach text
      </button>
    </>}
    {attach && <SourceTextForm path={path} uploadsConfigured={uploadsConfigured} onClose={() => setAttach(false)} onSaved={(entry) => {
      setTexts((previous) => [entry, ...(previous ?? []).filter((item) => item.id !== entry.id)]);
      setAttach(false);
      setNotice("saved");
    }} />}
    {remove && <Modal title="Remove source text?" onClose={() => setRemove(null)}>
      <p>Remove the text for “{remove.locator}” from this project. The saved source and its citations will still be available.</p>
      <p id={removalWarningId} className="notice warning">Removing this text also deletes its linked claim checks.
        Matrix details will remain without their passage links. Affected claims still in the draft need new evidence checks
        before verified export. You can still download a draft.</p>
      {removeError && <p className="notice warning" role="alert">{removeError}</p>}
      <div className="dialog-actions">
        <button type="button" className="button secondary" disabled={removing} onClick={() => setRemove(null)}>Cancel</button>
        <button type="button" className="button primary" aria-describedby={removalWarningId} disabled={removing} onClick={() => void removeText()}>
          {removing ? "Removing…" : "Remove text"}
        </button>
      </div>
    </Modal>}
  </section>;
}
