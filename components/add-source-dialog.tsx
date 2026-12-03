"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "@/components/primitives";
import { DuplicateReviewDetails } from "@/components/duplicate-review";
import { projectRequest } from "@/lib/api-client";
import { manualSourceTypes, type DuplicateReview, type SavedSource, type SourceSaveResponse } from "@/lib/workflow";

export function AddSourceDialog({ mode, projectId, onClose, onSaved }: {
  mode: "doi" | "manual";
  projectId: string;
  onClose: () => void;
  onSaved: (source: SavedSource) => void;
}) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState<{ details: DuplicateReview; payload: Record<string, unknown>; reviewed: string[] } | null>(null);
  const request = useRef<AbortController | null>(null);
  const manual = mode === "manual";

  useEffect(() => () => request.current?.abort(), []);

  async function save(payload: Record<string, unknown>, reviewed: string[] = []) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPending(true);
    try {
      const result = await projectRequest<SourceSaveResponse>(projectId, "POST", {
        ...payload, keepSeparateFrom: reviewed,
      }, controller.signal);
      if (controller.signal.aborted) return;
      if ("source" in result) onSaved(result.source);
      else setReview({ details: result.duplicateReview, payload, reviewed });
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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? "").trim();
    void save(manual ? {
      action: "save-manual",
      title: field("title"),
      authors: field("authors").split(/\r?\n/).map((author) => author.trim()).filter(Boolean),
      manualType: field("manualType"),
      year: field("year") ? Number(field("year")) : null,
      publication: field("publication") || null,
      url: field("url") || null,
    } : { action: "save-doi", doi: field("doi") });
  }

  return (
    <Modal title={review ? "Review similar sources" : manual ? "Add source manually" : "Add source by DOI"} onClose={onClose}>
      <form hidden={Boolean(review)} onChange={() => setError("")} onSubmit={submit}>
        <fieldset className="form-stack add-source-fields" disabled={pending}>
          {manual ? <>
            <label className="field">Title <input name="title" required maxLength={600} /></label>
            <label className="field">Authors (optional)
              <textarea name="authors" rows={2} maxLength={10_050} placeholder="Family name, Given name" />
              <small>Enter one author or organization per line.</small>
            </label>
            <div className="form-row manual-source-fields">
              <label className="field">Source type
                <select name="manualType">
                  {manualSourceTypes.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
                </select>
              </label>
              <label className="field">Publication year (optional)
                <input name="year" type="number" min={1000} max={2200} step={1} inputMode="numeric" />
              </label>
            </div>
            <label className="field">Journal or publisher (optional) <input name="publication" maxLength={300} /></label>
            <label className="field">Source link (optional) <input name="url" type="url" maxLength={2000} placeholder="https://" /></label>
            <p>PenPal will mark this reference as user supplied in your library and draft.</p>
          </> : <>
            <label className="field">DOI or DOI link
              <input name="doi" type="text" inputMode="url" required maxLength={430} autoCapitalize="none" spellCheck={false}
                placeholder="10.1596/978-1-4648-1897-4" />
            </label>
            <p>PenPal checks OpenAlex and Crossref and saves the source to this project.</p>
          </>}
          {error && <p className="notice warning" role="alert">{error}</p>}
          <button className="button primary" type="submit">
            {manual ? pending ? "Saving source…" : "Save source" : pending ? "Checking DOI…" : "Find and save source"}
          </button>
        </fieldset>
      </form>
      {review && <DuplicateReviewDetails projectId={projectId} review={review.details} saving={pending} error={error}
        onBack={() => { setError(""); setReview(null); }}
        onKeep={() => void save(review.payload, [...review.reviewed, ...review.details.candidates.map((source) => source.id)])} />}
    </Modal>
  );
}
