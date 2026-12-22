"use client";

import { useState } from "react";
import Link from "next/link";
import { EttaAvatar } from "@/components/primitives";
import type { ResultsPreview } from "@/lib/analysis-writing";
import { projectPath } from "@/lib/workflow";

export function AnalysisToDraft({ projectId, preview, sections, ready, version, onInsert }: {
  projectId: string; preview: ResultsPreview | null; sections: { id: string; title: string }[];
  ready: boolean; version: number; onInsert: (section: string, table: boolean) => string | null;
}) {
  const [section, setSection] = useState(sections.some(s => s.id === "results") ? "results" : "");
  const [table, setTable] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState("");
  if (dismissed) return null;
  const path = preview && "/api/projects/" + projectId + "/datasets/" + preview.datasetId + "/analysis?run=" + preview.id;
  return <section aria-label="Add analysis to manuscript" className="panel detail-panel form-stack analysis-to-draft">
    <div className="heading-actions">
      <h2 className="review-summary-heading"><EttaAvatar />Review analysis results</h2>
      <button className="text-button inline-link" type="button" onClick={() => setDismissed(true)}>Dismiss</button>
    </div>
    {preview && path ? <>
      <p className="profile-field-note">{preview.source}</p>
      <p>{preview.summary}</p>
      {preview.warnings.map((warning, i) => <p className="notice warning" key={i}>Caution · {warning}</p>)}
      <details className="export-details">
        <summary>Check assumptions and provenance</summary>
        {preview.assumptions.length > 0 && <ul>{preview.assumptions.map((item, i) => <li key={i}>{item}</li>)}</ul>}
        <div className="project-action-buttons">
          <a className="inline-link" href={path + "&download=manifest"}>Download run manifest</a>
          <a className="inline-link" href={path + "&download=package"}>Download reproducibility package</a>
        </div>
      </details>
      <label className="field">Add to the end of
        <select value={section} onChange={(e) => { setError(""); setSection(e.target.value); }}>
          <option value="">Choose a section</option>
          {sections.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>
      {preview.table && <>
        <label className="check-row"><input type="checkbox" checked={table} onChange={e => setTable(e.target.checked)} />
          Include an editable statistics table</label>
        {table && <div tabIndex={0} role="region" aria-label="Statistics preview" className="dataset-grid-scroll">
          <table className="dataset-table"><caption>{preview.table.caption}</caption>
            <thead><tr>{preview.table.rows[0].map(item => <th key={item} scope="col">{item}</th>)}</tr></thead>
            <tbody>{preview.table.rows.slice(1).map(([key, value]) => <tr key={key}><th scope="row">{key}</th><td>{value}</td></tr>)}</tbody>
          </table>
        </div>}
      </>}
      <p className="profile-field-note">{ready ? "This appends the summary, cautions and run reference after revision " + (version + 1) +
        ". Existing text stays in place. Check edited figures against the original run." : "Finish saving your current draft before inserting results."}</p>
      {error && <p role="alert" className="notice warning">{error}</p>}
      <div><button type="button" className="button primary" disabled={!ready || !sections.some(s => s.id === section)}
        onClick={() => {
          const message = onInsert(section, table);
          if (message) setError(message);
          else setDismissed(true);
        }}>Insert results into draft</button></div>
    </> : <p role="status">This completed run could not be opened for this manuscript. Choose a saved analysis from this project.</p>}
    <Link className="inline-link" href={projectPath(projectId, "data")}>Back to project data</Link>
  </section>;
}
