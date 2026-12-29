"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { folderLabels, projectFolders } from "@/lib/project-management";
import { type ActiveExport, expireExport, sameProject } from "@/lib/privacy-client";

type Project = { id: string; title: string; lifecycle: string; created_at: string };
type ExportState = { status: "idle" | "working" | "expired" } | { status: "failed"; error: string }
  | { status: "ready"; url: string; name: string; project: Project | null; historyIncluded: boolean };

function projectLabel(project: Project, picker = false) {
  const folder = projectFolders.find(item => item === project.lifecycle);
  const location = folder ? folderLabels[folder] : "Unknown folder";
  if (picker) return location + " · ID …" + project.id.slice(-8) + " · " + project.title;
  return project.title + " · " + location + " · ID ending in " + project.id.slice(-8);
}

export function AccountDataExport({ projects, accountBlocked, accountRevision, statusUnavailable }: {
  projects: Project[] | null; accountBlocked: boolean; accountRevision: string; statusUnavailable: boolean;
}) {
  const [selected, setSelected] = useState<Project | null>(projects?.[0] ?? null);
  const [state, setState] = useState<ExportState>({ status: "idle" });
  const current = selected && projects?.find(project => sameProject(project, selected));
  const active = useRef<ActiveExport | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => () => active.current?.controller.abort(), []);
  useLayoutEffect(() => {
    const operation = active.current;
    if (!operation) return;
    if (expireExport(operation, current, accountBlocked, accountRevision)) {
      active.current = null;
      setState({ status: "expired" });
    }
  }, [current, accountBlocked, accountRevision]);

  async function prepare(project: Project | null, button: HTMLButtonElement) {
    trigger.current = button;
    active.current?.controller.abort();
    const operation = new AbortController();
    active.current = { controller: operation, project, revision: accountRevision };
    const { signal } = operation;
    setState({ status: "working" });
    try {
      const query = project ? "?" + new URLSearchParams({ project: project.id }) : "";
      const response = await fetch("/api/account/data-export" + query, { cache: "no-store", signal });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(typeof data.error === "string" ? data.error : "The archive could not be prepared.");
      }
      if (response.headers.get("content-type") !== "application/zip") throw new Error("The archive could not be prepared.");
      const archive = await response.blob();
      if (signal.aborted) return;
      const url = URL.createObjectURL(archive);
      // The download belongs to this request and expires when its scope changes.
      signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
      setState({ status: "ready", url, project,
        historyIncluded: response.headers.get("X-PenPal-Reassessment-History") === "included",
        name: project ? `penpal-project-${project.id}.zip` : "penpal-account-data.zip" });
    } catch (error) {
      if (signal.aborted) return;
      active.current = null;
      setState({ status: "failed", error: error instanceof Error ? error.message : "The archive could not be prepared." });
    }
  }

  const working = state.status === "working";
  return <section className="panel detail-panel form-stack" aria-labelledby="data-export-title">
    <div>
      <h2 id="data-export-title">Export your data</h2>
      <p>Save this ZIP somewhere private. It can contain notes, draft revisions, source text and original manuscript and dataset files.</p>
      <details className="export-details">
        <summary>What does each ZIP contain?</summary>
        <p>A project ZIP covers the selected project. An account ZIP includes stored projects in Archive and Trash,
          your sign-in email, usage and any saved feedback, pilot or billing records.</p>
        <p>Open penpal-data.json to check the inventory and original file list. Reassessment records mark where evidence was removed.
          A record can remain after a new check. Open Review to see which claims still need attention.</p>
        <p>Deleting a project or account leaves copies you have already downloaded on your device.</p>
      </details>
    </div>
    {projects === null ? <p className="notice warning">The project list is unavailable. Reload to try again.</p>
      : projects.length > 0 && <label className="field form-stack">Project
        <select disabled={statusUnavailable} value={current?.id ?? ""} onChange={(event) => {
          active.current?.controller.abort();
          active.current = null;
          setState({ status: "idle" });
          setSelected(projects.find(item => item.id === event.target.value) ?? null);
        }}>
          {!current && <option value="">Choose a project</option>}
          {projects.map((project) => <option key={project.id} value={project.id}>{projectLabel(project, true)}</option>)}
        </select>
      </label>}
    <div className="heading-actions">
      {current && <button type="button" className="button" disabled={working || statusUnavailable}
        onClick={(event) => void prepare(current, event.currentTarget)}>Prepare project export</button>}
      <button type="button" className="button secondary" disabled={working || accountBlocked} onClick={(event) => void prepare(null, event.currentTarget)}>Prepare account export</button>
    </div>
    <div role="status">
      {state.status === "expired" && <p>Project deletion changed this export. Prepare a new ZIP to download your data.</p>}
      {statusUnavailable ? <p>Refresh deletion status below before preparing an export.</p>
        : accountBlocked && <p>Account exports are paused until project deletion is resolved. Check deletion status below.</p>}
      {working && <p>Preparing your archive…</p>}
      {state.status === "ready" && (!state.project || state.project.id === current?.id) && <div className="form-stack">
        <p>{state.project ? projectLabel(state.project) : "This ZIP includes your account records and all stored projects."}</p>
        {!state.historyIncluded && <p className="notice warning">Reassessment history could not be confirmed for every project.
          Check the inventory in penpal-data.json before relying on this copy.</p>}
        <div className="heading-actions"><a className="button" href={state.url} download={state.name}>
          {state.project ? "Download project ZIP" : "Download account ZIP"}
        </a>
          <button type="button" className="button secondary" onClick={() => {
            active.current?.controller.abort();
            active.current = null;
            setState({ status: "idle" });
            trigger.current?.focus();
          }}>Clear download link</button>
        </div>
      </div>}
      {state.status === "failed" && <p className="notice warning">{state.error}</p>}
    </div>
  </section>;
}
