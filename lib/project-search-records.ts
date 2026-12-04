import "server-only";
import { withPathwayOutline } from "@/lib/outline";
import { findDraftSections, projectSearchExcerpt, projectSearchLimit, type ProjectNote, type ProjectNoteInput,
  type ProjectNoteSummary, type ProjectSearchInput, type ProjectSearchResult, type ProjectSearchResponse } from "@/lib/project-search";
import { writer, type getSession } from "@/lib/supabase";
import type { Project } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type LibraryMatch = { kind: "sources" | "notes"; id: string; title: string | null; match_text: string | null };
type NoteSave = { status: "saved"; note: ProjectNote } | { status: "conflict" | "invalid" | "not-found" | "invalid-source" };
const noteSummaryColumns = "id,title,updated_at";
const noteColumns = `${noteSummaryColumns},body,section_id,source_id,version` as const;
export const notePageSize = 20;

export async function searchProject(session: Session, project: Project, input: ProjectSearchInput): Promise<ProjectSearchResponse> {
  const { query, kind } = input;
  const draft = kind === "draft" || kind === "all"
    ? findDraftSections(withPathwayOutline(project.draft, project.pathway, project.mode), query) : [];
  let libraryMatches: LibraryMatch[] = [];
  if (kind !== "draft") {
    const { data, error } = await session.client.rpc("find_research_project_records", {
      p_project_id: project.id, p_query: query, p_kind: kind,
    });
    if (error) throw error;
    libraryMatches = data as LibraryMatch[];
  }
  const library = libraryMatches.map((row): ProjectSearchResult => ({
    kind: row.kind, id: row.id, title: row.title ?? "Saved source", excerpt: projectSearchExcerpt(row.match_text ?? "", query),
  }));
  const groups = [draft, library.filter(({ kind }) => kind === "sources"), library.filter(({ kind }) => kind === "notes")];
  return {
    results: groups.flatMap((items) => items.slice(0, projectSearchLimit)),
    limited: groups.flatMap((items) => items.length > projectSearchLimit ? [items[0].kind] : []),
  };
}

export async function listProjectNotes(session: Session, id: string, page: number) {
  const offset = page * notePageSize;
  const { data, error } = await session.client.from("research_project_notes").select(noteSummaryColumns)
    .eq("project_id", id).eq("owner_id", session.id).order("updated_at", { ascending: false }).order("id")
    .range(offset, offset + notePageSize);
  if (error) throw error;
  const notes = data as ProjectNoteSummary[];
  return { notes: notes.slice(0, notePageSize), hasMore: notes.length > notePageSize };
}

export async function readProjectNote(session: Session, id: string, noteId: string) {
  const { data, error } = await session.client.from("research_project_notes").select(noteColumns)
    .eq("project_id", id).eq("owner_id", session.id).eq("id", noteId).maybeSingle();
  if (error) throw error;
  return data as ProjectNote | null;
}

export async function saveProjectNote(session: Session, id: string, input: ProjectNoteInput): Promise<NoteSave> {
  const { data, error } = await writer().rpc("save_research_project_note", {
    p_owner_id: session.id, p_project_id: id, p_note_id: input.id, p_version: input.version,
    p_title: input.title, p_body: input.body, p_section_id: input.section_id, p_source_id: input.source_id,
  });
  if (error?.code === "23503") return { status: "invalid-source" };
  if (error) throw error;
  return data as NoteSave;
}
