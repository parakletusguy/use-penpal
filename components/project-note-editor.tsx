"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { Save } from "lucide-react";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { projectNoteInput, type ProjectNote } from "@/lib/project-search";
import { projectNotePath, projectPath, sourcePath, type DraftSection } from "@/lib/workflow";

type NoteSource = { id: string; title: string };

export function ProjectNoteEditor({ projectId, note, outline, sources }: {
  projectId: string; note?: ProjectNote; outline: DraftSection["attrs"][]; sources: NoteSource[];
}) {
  const router = useRouter();
  const prefix = useId();
  const newId = useRef<string>(undefined);
  const [saved, setSaved] = useState(note);
  const [fields, setFields] = useState({
    title: note?.title ?? "", body: note?.body ?? "", section_id: note?.section_id ?? "", source_id: note?.source_id ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const selectedSource = sources.find(({ id }) => id === saved?.source_id);
  const selectedSection = outline.find(({ id }) => id === saved?.section_id);

  function change(name: keyof typeof fields, value: string) {
    setFields((previous) => ({ ...previous, [name]: value }));
    setNotice("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || conflict) return;
    newId.current ??= crypto.randomUUID();
    const input = projectNoteInput.safeParse({
      ...fields, id: saved?.id ?? newId.current, version: saved?.version ?? null,
      section_id: fields.section_id || null, source_id: fields.source_id || null,
    });
    if (!input.success) { setError("Enter a title and note."); return; }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await requestJson<{ note: ProjectNote }>("/api/projects/" + projectId + "/notes", {
        method: "POST", signal: AbortSignal.timeout(20_000), headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input.data),
      });
      setSaved(result.note);
      setNotice("Note saved.");
      if (!note) router.replace(projectNotePath(projectId, result.note.id));
      router.refresh();
    } catch (failure) {
      if (failure instanceof ProjectRequestError && failure.status === 409) setConflict(true);
      setError(failure instanceof Error ? failure.message : "The note could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="panel detail-panel form-stack" onSubmit={(event) => void save(event)}>
    <h2>{saved ? saved.title : "New note"}</h2>
    {selectedSection && <Link className="inline-link" href={projectPath(projectId, "write") + "&section=" + encodeURIComponent(selectedSection.id)}>
      Open {selectedSection.title}
    </Link>}
    {selectedSource && <Link className="inline-link" href={sourcePath(projectId, selectedSource.id)}>Open {selectedSource.title}</Link>}
    <div className="field">
      <label htmlFor={prefix + "-title"}>Title</label>
      <input id={prefix + "-title"} value={fields.title} onChange={(event) => change("title", event.target.value)}
        maxLength={140} required disabled={busy} />
    </div>
    <div className="field">
      <label htmlFor={prefix + "-body"}>Note</label>
      <textarea id={prefix + "-body"} value={fields.body} onChange={(event) => change("body", event.target.value)}
        maxLength={4000} rows={7} required disabled={busy} />
    </div>
    <div className="field">
      <label htmlFor={prefix + "-section"}>Link to manuscript section</label>
      <select id={prefix + "-section"} value={fields.section_id} onChange={(event) => change("section_id", event.target.value)} disabled={busy}>
        <option value="">None</option>
        {outline.map(({ id, title }) => <option value={id} key={id}>{title}</option>)}
      </select>
    </div>
    <div className="field">
      <label htmlFor={prefix + "-source"}>Link to saved source</label>
      <select id={prefix + "-source"} value={fields.source_id} onChange={(event) => change("source_id", event.target.value)} disabled={busy}>
        <option value="">None</option>
        {sources.map(({ id, title }) => <option value={id} key={id}>{title}</option>)}
      </select>
    </div>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    <div className="project-action-buttons">
      <button className="button primary" type="submit" disabled={busy || conflict}>
        <Save size={17} aria-hidden="true" />{busy ? "Saving…" : "Save note"}
      </button>
      {conflict && <button className="button secondary" type="button" onClick={() => window.location.reload()}>Discard edits and reload</button>}
    </div>
  </form>;
}
