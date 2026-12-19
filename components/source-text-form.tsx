"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { requestJson } from "@/lib/api-client";
import { sourceTextAttestation, sourceTextFileByteLimit, sourceTextInput, sourceTextLimit, sourceTextRights, type SourceTextSummary } from "@/lib/workflow";
import { Modal } from "@/components/primitives";

export function SourceTextForm({ path, uploadsConfigured, onClose, onSaved }: {
  uploadsConfigured: boolean;
  path: string;
  onClose: () => void;
  onSaved: (entry: SourceTextSummary) => void;
}) {
  const [origin, setOrigin] = useState<"pasted" | "text-file">("pasted");
  const [pasted, setPasted] = useState("");
  const [kind, setKind] = useState("excerpt");
  const [rights, setRights] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const lastRequest = useRef<{ key: string; id: string } | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    const controller = new AbortController();
    active.current = controller;
    setSaving(true);
    setError("");
    try {
      const file = fields.get("file");
      let body = String(fields.get("body") ?? "");
      if (origin === "text-file") {
        if (!uploadsConfigured) throw new Error("File scanning is unavailable. Try uploading again later.");
        if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".txt") || !file.size) {
          throw new Error("Choose a plain-text .txt file.");
        }
        if (file.size > sourceTextFileByteLimit) throw new Error("This file is too large. Choose a smaller .txt file.");
        try { body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); }
        catch { throw new Error("Use a .txt file saved in UTF-8."); }
      }
      const payload = {
        body, kind, locator: value("locator") || (kind === "full-text" ? "Entire document" : ""),
        origin: origin === "text-file" && file instanceof File ? { kind: origin, fileName: file.name } : { kind: "pasted" },
        originUrl: value("originUrl") || null,
        rightsBasis: rights,
        rightsNote: value("rightsNote") || null,
        attestation: fields.get("attestation") === "on" ? sourceTextAttestation : null,
      };
      const key = JSON.stringify(payload);
      const id = lastRequest.current?.key === key ? lastRequest.current.id : crypto.randomUUID();
      const parsed = sourceTextInput.safeParse({ id, ...payload });
      if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Check the text and its source details.");
      lastRequest.current = { key, id };
      const { entry } = await requestJson<{ entry: SourceTextSummary }>(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Preserve line endings and the UTF-8 signature for the server's file safety check.
        body: JSON.stringify(origin === "text-file" ? { ...parsed.data, body } : parsed.data),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) onSaved(entry);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not save source text.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <Modal title="Attach source text" onClose={onClose}>
    <form onSubmit={(event) => void submit(event)}>
      <fieldset className="form-stack add-source-fields" disabled={saving}>
        <div className="form-row manual-source-fields">
          <label className="field">Amount of text
            <select name="kind" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="excerpt">Excerpt</option><option value="full-text">Full text</option>
            </select>
          </label>
          <label className="field">Text input
            <select name="origin" value={origin}
              onChange={(event) => setOrigin(event.target.value === "text-file" ? "text-file" : "pasted")}>
              <option value="pasted">Paste text</option><option value="text-file" disabled={!uploadsConfigured}>Upload .txt</option>
            </select>
          </label>
        </div>
        {!uploadsConfigured && <p className="notice warning" role="status">
          File scanning is unavailable. You can still paste text you have permission to use.
        </p>}
        {origin === "pasted" ? <label className="field">Paste source text
          <textarea name="body" rows={4} maxLength={sourceTextLimit} required value={pasted}
            onChange={(event) => setPasted(event.target.value)} />
        </label> : <label className="field">UTF-8 text file
          <input name="file" type="file" accept=".txt,text/plain" required />
          <span className="profile-field-note">PenPal scans the file before saving its text. Only the text and source details are kept.</span>
        </label>}
        <label className="field">Page or section{kind === "full-text" ? " (optional)" : ""}
          <input name="locator" maxLength={200} required={kind === "excerpt"}
            placeholder={kind === "excerpt" ? "Results, page 6" : "Entire document"} />
        </label>
        <label className="field">Original link (optional)
          <input name="originUrl" type="url" maxLength={2000} placeholder="https://" />
        </label>
        <label className="field">Rights to use the text
          <select name="rightsBasis" required value={rights} onChange={(event) => setRights(event.target.value)}>
            <option value="" disabled>Select rights</option>
            {Object.entries(sourceTextRights).map(([basis, label]) => <option key={basis} value={basis}>{label}</option>)}
          </select>
        </label>
        {(rights === "licence" || rights === "permission") && <label className="field">Licence or permission details
          <input name="rightsNote" maxLength={400} required />
        </label>}
        <label className="check">
          <input name="attestation" type="checkbox" required />
          <span>I have permission to store this text in PenPal.</span>
        </label>
        <p>Plain text up to 100,000 characters. Saved privately in this project.</p>
        {error && <p className="notice warning" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="button primary">{saving ? origin === "text-file" ? "Scanning and saving…" : "Saving text…" : "Save text"}</button>
        </div>
      </fieldset>
    </form>
  </Modal>;
}
