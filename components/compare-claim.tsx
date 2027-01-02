"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { requestJson } from "@/lib/api-client";
import { projectNoteInput, type ProjectNote } from "@/lib/project-search";
import { projectNotePath, passagePath, sourcePath, type EvidenceResult } from "@/lib/workflow";
import type { SelectedClaim } from "@/components/claim-check";

type Props = {
  projectId: string; sourceId: string; title: string; claim: SelectedClaim; passage: EvidenceResult | null;
  onBack: () => void; onClose: () => void; onDirty: (value: boolean) => void;
};

export function CompareClaim({ projectId, sourceId, title, claim, passage, onBack, onClose, onDirty }: Props) {
  const path = "/api/projects/" + projectId;
  const [abstract, setAbstract] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const noteId = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const evidence = passage?.body ?? abstract;
  const locator = passage ? passage.locator + " · Passage " + passage.passage_no : "Saved abstract";
  const source = passage ? passagePath(projectId, passage) : sourcePath(projectId, sourceId);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    if (passage) return;
    const controller = new AbortController();
    void requestJson<{ abstract: string }>(path + "/claims?abstract=" + sourceId, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
    }).then(data => {
      if (!controller.signal.aborted) {
        if (data.abstract?.trim()) setAbstract(data.abstract);
        else setUnavailable(true);
      }
    }).catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    return () => controller.abort();
  }, [attempt, passage, path, sourceId]);

  async function save() {
    if (!text.trim() || !evidence || pending || saved) return;
    noteId.current ??= crypto.randomUUID();
    const location = "Revision " + (claim.version + 1) + " · Paragraph " + (claim.span.paragraph + 1);
    const body = [location, claim.text, locator, "My reading", text.trim()].join("\n\n");
    const input = projectNoteInput.safeParse({
      id: noteId.current, version: null, source_id: sourceId, section_id: claim.sectionId,
      title: "Claim comparison · " + location, body,
    });
    if (!input.success) { setError("Check the note length and try again."); return; }
    setPending(true);
    setError("");
    setConfirm(false);
    try {
      const result = await requestJson<{ note: ProjectNote }>(path + "/notes", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input.data), signal: AbortSignal.timeout(20000),
      });
      if (result.note.id !== input.data.id || result.note.body !== body ||
          result.note.source_id !== sourceId || result.note.section_id !== claim.sectionId) {
        setError("The saved note differs from the current comparison. Check Project notes before retrying.");
        return;
      }
      setSaved(result.note.id);
      onDirty(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t confirm the save. Check Project notes and retry.");
    } finally { setPending(false); }
  }

  return <div className="form-stack claim-selection">
    <h3 tabIndex={-1} ref={heading}>Compare evidence yourself</h3>
    <div><strong>Your claim · Revision {claim.version + 1}</strong>
      <blockquote className="supplied-text-body">{claim.text}</blockquote></div>
    <div><strong>{title}</strong><p>{locator}</p>
      {evidence ? <blockquote className="supplied-text-body comparison-body" tabIndex={0}>{evidence}</blockquote>
        : unavailable ? <div className="notice warning" role="alert">
          The saved abstract couldn’t be opened.{" "}
          <button type="button" className="text-button" onClick={() => { setUnavailable(false); setAttempt(value => value + 1); }}>Try again</button>
        </div> : <p role="status">Opening saved evidence…</p>}
      <Link href={source} target="_blank" rel="noopener" prefetch={false}>Open source in a new tab</Link>
    </div>
    {saved ? <div role="status" className="notice">Saved to Project notes.{" "}
      <Link href={projectNotePath(projectId, saved)}>Open your comparison</Link>
    </div> : evidence && <>
      <label className="field">What does the evidence support? What is missing?
        <textarea rows={4} maxLength={2200} disabled={pending} value={text}
          onChange={event => { setText(event.target.value); onDirty(Boolean(event.target.value.trim())); setConfirm(false); setError(""); }} />
      </label>
      <p className="profile-field-note">Save your claim, location and interpretation in a private project note.
        This sends nothing to OpenAI and leaves the draft and claim status unchanged.</p>
      {error && <p role="alert" className="notice warning">{error}</p>}
      <div><button type="button" className="button primary" disabled={!text.trim() || pending}
        onClick={() => void save()}>{pending ? "Saving…" : "Save comparison to notes"}</button></div>
    </>}
    {confirm && <p role="alert">Your comparison has unsaved text. Save it or discard it to return.</p>}
    <div className="heading-actions">
      <button type="button" className="button secondary" disabled={pending}
        onClick={() => { if (!saved && text.trim() && !confirm) setConfirm(true); else onBack(); }}>
        {confirm ? "Discard and go back" : "Back to claim"}</button>
      {saved && <button type="button" className="button primary" onClick={onClose}>Done</button>}
    </div>
  </div>;
}
