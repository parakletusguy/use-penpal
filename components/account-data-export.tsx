"use client";

import { useEffect, useState } from "react";

type Project = { id: string; title: string; lifecycle: string };
type ExportState = { status: "idle" | "working" } | { status: "failed"; error: string }
  | { status: "ready"; url: string; name: string };

export function AccountDataExport({ projects }: { projects: Project[] | null }) {
  const [selected, setSelected] = useState(projects?.[0]?.id ?? "");
  const [state, setState] = useState<ExportState>({ status: "idle" });
  const url = state.status === "ready" ? state.url : null;
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  async function prepare(id?: string) {
    setState({ status: "working" });
    try {
      const query = id ? "?" + new URLSearchParams({ project: id }) : "";
      const response = await fetch("/api/account/data-export" + query, { cache: "no-store" });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(typeof data.error === "string" ? data.error : "The archive could not be prepared.");
      }
      if (response.headers.get("content-type") !== "application/zip") throw new Error("The archive could not be prepared.");
      const archive = await response.blob();
      setState({ status: "ready", url: URL.createObjectURL(archive),
        name: id ? `penpal-project-${id}.zip` : "penpal-account-data.zip" });
    } catch (error) {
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
      : projects.length > 0 && <label className="field">Project
        <select value={selected} onChange={(event) => setSelected(event.target.value)} disabled={working}>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.title}
            {project.lifecycle === "active" ? "" : project.lifecycle === "archived" ? " (archived)" : " (in trash)"}
          </option>)}
        </select>
      </label>}
    <div className="heading-actions">
      {projects && projects.length > 0 && <button type="button" className="button" disabled={working || !selected}
        onClick={() => void prepare(selected)}>Prepare project export</button>}
      <button type="button" className="button secondary" disabled={working} onClick={() => void prepare()}>Prepare account export</button>
    </div>
    <div role="status">
      {working && <p>Preparing your archive…</p>}
      {state.status === "ready" && <a className="button" href={state.url} download={state.name}>Download ZIP</a>}
      {state.status === "failed" && <p className="notice warning">{state.error}</p>}
    </div>
  </section>;
}
