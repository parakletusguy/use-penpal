"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "@/components/primitives";
import { projectRequest } from "@/lib/api-client";
import type { SavedSource } from "@/lib/workflow";

export function DoiSourceDialog({ projectId, onClose, onSaved }: {
  projectId: string;
  onClose: () => void;
  onSaved: (source: SavedSource) => void;
}) {
  const [doi, setDoi] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPending(true);
    try {
      const { source } = await projectRequest<{ source: SavedSource }>(projectId, "POST",
        { action: "save-doi", doi }, controller.signal);
      if (!controller.signal.aborted) onSaved(source);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : "Could not save the source. Try again.");
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(false);
      }
    }
  }

  return (
    <Modal title="Add source by DOI" onClose={onClose}>
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        <label className="field">DOI or DOI link
          <input type="text" inputMode="url" required maxLength={430} autoCapitalize="none" spellCheck={false}
            placeholder="10.1596/978-1-4648-1897-4" value={doi} readOnly={pending}
            onChange={(event) => { setDoi(event.target.value); setError(""); }} />
        </label>
        <p>PenPal checks OpenAlex and Crossref and saves the source to this project.</p>
        {error && <p className="notice warning" role="alert">{error}</p>}
        <button className="button primary" type="submit" disabled={pending}>
          {pending ? "Checking DOI…" : "Find and save source"}
        </button>
      </form>
    </Modal>
  );
}
