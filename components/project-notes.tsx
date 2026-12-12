import Link from "next/link";
import { Plus } from "lucide-react";
import { ProjectNoteEditor } from "@/components/project-note-editor";
import { listProjectNotes, readProjectNote } from "@/lib/project-search-records";
import { getSavedSource } from "@/lib/repository";
import type { getSession } from "@/lib/supabase";
import { projectIdSchema, projectNotePath, projectPath, type DraftSection, type SavedSource } from "@/lib/workflow";

export async function ProjectNotes({ session, projectId, outline, sources, requestedNote, newNote, page }: {
  session: NonNullable<Awaited<ReturnType<typeof getSession>>>; projectId: string; outline: DraftSection["attrs"][];
  sources: SavedSource[]; requestedNote?: string; newNote: boolean; page: number;
}) {
  const noteId = projectIdSchema.safeParse(requestedNote);
  const [archive, note] = await Promise.all([
    listProjectNotes(session, projectId, page),
    noteId.success ? readProjectNote(session, projectId, noteId.data) : Promise.resolve(null),
  ]);
  const choices = sources.map(({ id, title }) => ({ id, title }));
  if (note?.source_id && !choices.some(({ id }) => id === note.source_id)) {
    const source = await getSavedSource(session, projectId, note.source_id);
    if (source) choices.push({ title: source.title, id: source.id });
  }
  const base = projectNotePath(projectId);
  const folder = (next: number) => base + "&notePage=" + next;
  return <section>
    <header className="page-heading heading-actions">
      <div><h1>Project notes</h1><p>Save observations and link them to your work.</p></div>
      <div className="project-action-buttons">
        <Link className="button secondary" href={projectPath(projectId, "search")}>Search project</Link>
        <Link className="button primary" href={base + "&new=1"}><Plus size={17} aria-hidden="true" />New note</Link>
      </div>
    </header>
    {requestedNote && !note && <p className="notice warning" role="status">This note was not found in the project.</p>}
    <div className="project-notes-layout">
      <section className="panel detail-panel form-stack" aria-label="Saved notes">
        <h2>Saved notes</h2>
        {archive.notes.length === 0 && <p>{page === 0 ? "No saved notes yet." : "No notes on this page."}</p>}
        <ul className="project-result-list">
          {archive.notes.map(({ id, title }) => <li key={id}>
            <Link className="inline-link" href={projectNotePath(projectId, id)} aria-current={note?.id === id ? "page" : undefined}>
              {title}
            </Link>
          </li>)}
        </ul>
        {(page > 0 || archive.hasMore) && <div className="project-action-buttons" aria-label="Note pages">
          {page > 0 && <Link className="button secondary" href={folder(page - 1)}>Newer notes</Link>}
          {archive.hasMore && <Link className="button secondary" href={folder(page + 1)}>Older notes</Link>}
        </div>}
      </section>
      {(note || newNote) && <ProjectNoteEditor key={note?.id ?? "new"} projectId={projectId} note={note ?? undefined}
        outline={outline} sources={choices} />}
    </div>
  </section>;
}
