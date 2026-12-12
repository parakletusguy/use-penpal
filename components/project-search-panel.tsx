"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { projectSearchInput, projectSearchKinds, projectSearchLimit, resultLabels,
  type ProjectSearchKind, type ProjectSearchResponse, type ProjectSearchResult } from "@/lib/project-search";
import { projectNotePath, projectPath, sourcePath } from "@/lib/workflow";

function resultLocation(id: string, result: ProjectSearchResult) {
  if (result.kind === "notes") return projectNotePath(id, result.id);
  if (result.kind === "sources") return sourcePath(id, result.id);
  return projectPath(id, "write") + (result.id ? "&section=" + encodeURIComponent(result.id) : "");
}

export function ProjectSearchPanel({ projectId }: { projectId: string }) {
  const fields = useId();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ProjectSearchKind>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [response, setResponse] = useState<ProjectSearchResponse>();

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const input = projectSearchInput.safeParse({ kind, query });
    if (!input.success) { setError("Enter between 2 and 120 characters."); return; }
    setBusy(true);
    setError("");
    setResponse(undefined);
    try {
      setResponse(await requestJson<ProjectSearchResponse>("/api/projects/" + projectId + "/search", {
        method: "POST", signal: AbortSignal.timeout(15_000), headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input.data),
      }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The search could not be completed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <header className="page-heading heading-actions">
      <div><h1>Search project</h1><p>Find saved draft text, sources, and notes.</p></div>
      <Link className="button secondary" href={projectNotePath(projectId)}>Project notes</Link>
    </header>
    <form className="panel detail-panel form-stack" role="search" aria-label="Search this project" onSubmit={(event) => void search(event)}>
      <div className="project-search-fields">
        <div className="field">
          <label htmlFor={fields + "-query"}>Search terms</label>
          <input id={fields + "-query"} value={query} onChange={(event) => setQuery(event.target.value)}
            type="search" minLength={2} maxLength={120} required disabled={busy} />
        </div>
        <div className="field">
          <label htmlFor={fields + "-kind"}>Search in</label>
          <select id={fields + "-kind"} value={kind} disabled={busy}
            onChange={(event) => {
              const selected = projectSearchKinds.find((value) => value === event.target.value);
              if (selected) setKind(selected);
            }}>
            {projectSearchKinds.map((value) => <option value={value} key={value}>{value === "all" ? "All saved items" : resultLabels[value]}</option>)}
          </select>
        </div>
      </div>
      <div><button className="button primary" type="submit" disabled={busy}>
        <Search size={17} aria-hidden="true" />{busy ? "Searching…" : "Search"}
      </button></div>
    </form>
    {error && <p className="notice warning project-result-status" role="alert">{error}</p>}
    {response && <>
      <p className="project-result-status" role="status">{response.results.length
        ? `${response.results.length} ${response.results.length === 1 ? "result" : "results"}`
        : "No saved items matched."}
      </p>
      {response.limited.length > 0 && <p className="project-result-status">
        Showing the first {projectSearchLimit} matches in {response.limited.map((value) => resultLabels[value]).join(", ")}.
      </p>}
      {response.results.length > 0 && <ul className="project-result-list" aria-label="Project search results">
        {response.results.map((result) => <li className="panel detail-panel" key={result.kind + ":" + result.id}>
          <p className="profile-field-note">{resultLabels[result.kind]}</p>
          <h2><Link className="inline-link" href={resultLocation(projectId, result)}>{result.title}</Link></h2>
          {result.excerpt && <p>{result.excerpt}</p>}
        </li>)}
      </ul>}
    </>}
  </section>;
}
