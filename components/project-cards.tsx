"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Archive, ArrowRight, ClipboardList, FolderOpen, Trash2 } from "lucide-react";
import { Modal } from "@/components/primitives";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { folderLabels, projectActions, projectFolderPath, projectFolders, projectManagementInput,
  type ProjectAction, type ProjectFolder, type ProjectSummary } from "@/lib/project-management";
import { reviewLabels } from "@/lib/research-profile";
import type { DashboardProject } from "@/lib/repository";
import { pathways, projectPath } from "@/lib/workflow";

const actionLabels: Record<ProjectAction, string> = {
  rename: "Rename", duplicate: "Duplicate", archive: "Archive", trash: "Move to trash", restore: "Restore",
};
const actionNotes: Record<ProjectAction, string> = {
  rename: "Update the name shown in Your projects.",
  duplicate: "Copy the saved manuscript, sources, evidence, and guidance into a new private project. The copy starts its own revision history.",
  archive: "You can still open this project from Archived.",
  trash: "You can restore this project from Trash. Restore it before opening it again.",
  restore: "This project will return to Active.",
};
const updated = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const emptyText: Record<ProjectFolder, { title: string; text: React.ReactNode }> = {
  active: { title: "No active projects", text: <>Create a project to get started. Looking for an existing project?
    Check <Link className="inline-link" href={projectFolderPath("archived")}>Archived</Link> or <Link className="inline-link" href={projectFolderPath("trashed")}>Trash</Link>,
    or confirm your email in <Link className="inline-link" href="/app/settings" prefetch={false}>account settings</Link>.</> },
  archived: { title: "No archived projects", text: "Projects you archive will appear here." },
  trashed: { title: "Trash is empty", text: "Projects you move to Trash can be restored here." },
};

function ProjectActivity({ projects }: { projects: DashboardProject[] }) {
  const recent = projects.flatMap(({ id, title, activity }) => activity?.savedAt
    ? [{ id, title, savedAt: activity.savedAt, revision: activity.version + 1 }] : [])
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt)).slice(0, 3);
  const pending = projects.flatMap(({ id, title, activity }) => activity?.pending.length
    ? [{ id, title, areas: activity.pending }] : []);
  const count = pending.reduce((total, project) => total + project.areas.length, 0);
  const incomplete = projects.some(project => !project.activity);

  if (!recent.length && !pending.length) return incomplete
    ? <p className="notice">Recent drafts and profile reminders are unavailable. You can still open your projects.</p>
    : null;

  return <section className="panel overview-card saved-sections" aria-labelledby="project-activity">
    <h2 id="project-activity">{recent.length ? "Recent drafts" : "Profile reminders"}</h2>
    {recent.length > 0 && <ul>
      {recent.map(({ id, title, savedAt, revision }) => <li key={id}>
        <div>
          <Link className="inline-link" href={projectPath(id, "write")} prefetch={false}>
            Resume {title}<ArrowRight size={16} aria-hidden="true" />
          </Link>
          <p>Revision {revision} · Saved <time dateTime={savedAt}>{updated.format(new Date(savedAt))} UTC</time></p>
        </div>
      </li>)}
    </ul>}
    {count > 0 && <details>
      <summary>{count} {count === 1 ? "area needs" : "areas need"} review after profile changes</summary>
      <ul>{pending.map(({ id, title, areas }) => <li key={id}>
        <ClipboardList size={16} aria-hidden="true" />
        <Link href={projectPath(id, "profile")} prefetch={false}>Review {title}</Link>
        <span>{areas.map(area => reviewLabels[area]).join(" · ")}</span>
      </li>)}</ul>
    </details>}
    {incomplete && <p>Some draft and profile details are unavailable.</p>}
  </section>;
}

export function ProjectCards({ projects, folder }: { projects: DashboardProject[]; folder: ProjectFolder }) {
  const router = useRouter();
  const titleId = useId();
  const attempt = useRef<{ key: string; operationId: string } | null>(null);
  const [selection, setSelection] = useState<{ project: ProjectSummary; action: ProjectAction }>();
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<{ text: string; copy?: string }>();
  const asksName = selection?.action === "rename" || selection?.action === "duplicate";

  function choose(project: ProjectSummary, action: ProjectAction) {
    setSelection({ project, action });
    setTitle(action === "duplicate" ? project.title.slice(0, 133) + " (copy)" : project.title);
    setError("");
    setConflict(false);
    setNotice(undefined);
  }

  async function submit() {
    if (!selection || pending || conflict) return;
    const { project, action } = selection;
    const update = { action, version: project.management_version, ...(asksName ? { title: title.trim() } : {}) };
    const key = JSON.stringify([project.id, update]);
    if (attempt.current?.key !== key) attempt.current = { key, operationId: crypto.randomUUID() };
    const input = projectManagementInput.safeParse({ ...update, operationId: attempt.current.operationId });
    if (!input.success) { setError("Enter a project name between 3 and 140 characters."); return; }

    setPending(true);
    setError("");
    try {
      const { id } = await requestJson<{ id: string }>("/api/projects/" + project.id + "/manage", {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30_000), body: JSON.stringify(input.data),
      });
      const actions = {
        rename: "Renamed to " + title.trim() + ".",
        duplicate: "Created " + title.trim() + ".",
        archive: "Moved " + project.title + " to Archived.",
        trash: "Moved " + project.title + " to Trash.",
        restore: "Restored " + project.title + " to Active.",
      };
      setNotice({ text: actions[action], copy: action === "duplicate" ? id : undefined });
      setSelection(undefined);
      attempt.current = null;
      router.refresh();
    } catch (failure) {
      if (failure instanceof ProjectRequestError && failure.status === 409) setConflict(true);
      setError(failure instanceof ProjectRequestError ? failure.message : "We couldn’t confirm this update. Try again.");
    } finally {
      setPending(false);
    }
  }

  const FolderIcon = folder === "trashed" ? Trash2 : folder === "archived" ? Archive : FolderOpen;

  return <>
    <nav className="project-folders" aria-label="Project folders">
      {projectFolders.map((item) => <Link className="button secondary" key={item} href={projectFolderPath(item)}
        aria-current={folder === item ? "page" : undefined}>{folderLabels[item]}</Link>)}
    </nav>
    {notice && <div className="notice project-notice" role="status">{notice.text}
      {notice.copy && <Link className="inline-link" href={projectPath(notice.copy)}>Open copy</Link>}
    </div>}
    {folder === "active" && <ProjectActivity projects={projects} />}
    {folder === "trashed" && projects.length > 0 && <p className="notice">
      Restore a project to open it. You can still export projects in Trash or request permanent deletion in{" "}
      <Link className="inline-link" href="/app/settings/privacy" prefetch={false}>Data and privacy</Link>.
    </p>}
    {projects.length ? <ul className="project-grid">
      {projects.map((project) => <li className="panel project-card" key={project.id}>
        <span className="tile-icon"><FolderIcon size={22} aria-hidden="true" /></span>
        <h2>{project.title}</h2>
        <p>{pathways.find(({ id }) => id === project.pathway)?.label} · {project.mode === "proposal" ? "Research proposal" : "Completed study"}</p>
        {project.activity && project.activity.version > 0 && <p>Draft revision {project.activity.version + 1}</p>}
        <p>Updated <time dateTime={project.updated_at}>{updated.format(new Date(project.updated_at))} UTC</time></p>
        {folder !== "trashed" && <Link className="inline-link" href={projectPath(project.id)}>
          Open project<span className="sr-only"> {project.title}</span> <ArrowRight size={16} aria-hidden="true" />
        </Link>}
        <details className="project-controls">
          <summary>Manage project<span className="sr-only"> {project.title}</span></summary>
          <div className="project-action-buttons">
            {projectActions[folder].map((action) => <button key={action} className="button secondary" type="button"
              aria-label={actionLabels[action] + " " + project.title} onClick={() => choose(project, action)}>{actionLabels[action]}</button>)}
          </div>
        </details>
      </li>)}
    </ul> : <section className="panel empty-panel">
      <FolderIcon size={29} aria-hidden="true" /><h2>{emptyText[folder].title}</h2><p>{emptyText[folder].text}</p>
    </section>}
    {selection && <Modal title={actionLabels[selection.action] + " " + selection.project.title} dismissible={!pending}
      onClose={() => setSelection(undefined)}>
      <form className="form-stack" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <p>{actionNotes[selection.action]}</p>
        {error && <p className="notice warning" role="alert">{error}</p>}
        {asksName && <div className="field">
          <label htmlFor={titleId}>Project name</label>
          <input id={titleId} value={title} disabled={pending || conflict} required minLength={3} maxLength={140}
            onChange={(event) => setTitle(event.target.value)} />
        </div>}
        <div className="project-action-buttons">
          {conflict ? <button className="button secondary" type="button" onClick={() => {
            setSelection(undefined);
            router.refresh();
          }}>Reload Your projects</button> :
            <button className={selection.action === "trash" ? "button secondary" : "button primary"} type="submit" disabled={pending}>
              {pending ? "Working…" : actionLabels[selection.action]}
            </button>}
          <button className="button secondary" type="button" disabled={pending} onClick={() => setSelection(undefined)}>Cancel</button>
        </div>
      </form>
    </Modal>}
  </>;
}
