"use client";

import { useEffect, useRef, useState } from "react";
import { folderLabels, projectFolders } from "@/lib/project-management";

type Project = { id: string; title: string; lifecycle: string };
type ExportState = { status: "idle" | "working" } | { status: "failed"; error: string }
  | { status: "ready"; url: string; name: string; project: Project | null };

function projectLabel(project: Project, picker = false) {
  const folder = projectFolders.find(item => item === project.lifecycle);
  const location = folder ? folderLabels[folder] : "Unknown folder";
  if (picker) return location + " · ID …" + project.id.slice(-8) + " · " + project.title;
  return project.title + " · " + location + " · ID ending in " + project.id.slice(-8);
}

export function AccountDataExport({ projects }: { projects: Project[] | null }) {
  const [selected, setSelected] = useState(projects?.[0]?.id ?? "");
  const [state, setState] = useState<ExportState>({ status: "idle" });
  const current = projects?.find(project => project.id === selected) ?? projects?.[0];
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function prepare(project: Project | null) {
    active.current?.abort();
    const operation = new AbortController();
    active.current = operation;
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
        name: project ? `penpal-project-${project.id}.zip` : "penpal-account-data.zip" });
    } catch (error) {
      if (signal.aborted) return;
      setState({ status: "failed", error: error instanceof Error ? error.message : "The archive could not be prepared." });
    }
  }

  const working = state.status === "working";
  return <section className="panel detail-panel form-stack" aria-labelledby="data-export-title">
    <div>
      <h2 id="data-export-title">Export your data</h2>
      <p>Download a ZIP with research records in JSON and original manuscript and dataset files saved in PenPal.</p>
    </div>
    {projects === null ? <p className="notice warning">The project list is unavailable. Reload to try again.</p>
      : projects.length > 0 && <label className="field form-stack">Project
        <select value={current?.id ?? ""} onChange={(event) => {
          active.current?.abort();
          setState({ status: "idle" });
          setSelected(event.target.value);
        }}>
          {projects.map((project) => <option key={project.id} value={project.id}>{projectLabel(project, true)}</option>)}
        </select>
      </label>}
    <div className="heading-actions">
      {current && <button type="button" className="button" disabled={working}
        onClick={() => void prepare(current)}>Prepare project export</button>}
      <button type="button" className="button secondary" disabled={working} onClick={() => void prepare(null)}>Prepare account export</button>
    </div>
    <div role="status">
      {working && <p>Preparing your archive…</p>}
      {state.status === "ready" && (!state.project || state.project.id === current?.id) && <div className="form-stack">
        <p>{state.project ? projectLabel(state.project) : "This ZIP includes your account records and all stored projects."}</p>
        <div><a className="button" href={state.url} download={state.name}>
          {state.project ? "Download project ZIP" : "Download account ZIP"}
        </a></div>
      </div>}
      {state.status === "failed" && <p className="notice warning">{state.error}</p>}
    </div>
  </section>;
}
