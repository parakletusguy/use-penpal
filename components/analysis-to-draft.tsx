"use client";

import { useState } from "react";
import Link from "next/link";
import { AnalysisDownloads } from "@/components/analysis-downloads";
import { EttaAvatar } from "@/components/primitives";
import { selectedResultsTable, type ResultsPreview, type ResultsTableChoice } from "@/lib/analysis-writing";
import { projectPath } from "@/lib/workflow";

export function AnalysisToDraft({ projectId, preview, sections, ready, version, onInsert }: {
  projectId: string; preview: ResultsPreview | null; sections: { id: string; title: string }[];
  ready: boolean; version: number; onInsert: (section: string, table: ResultsTableChoice) => string | null;
}) {
  const [section, setSection] = useState(sections.some(s => s.id === "results") ? "results" : "");
  const [table, setTable] = useState<ResultsTableChoice>(false);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState("");
  if (dismissed) return null;
  const selected = preview && selectedResultsTable(preview, table);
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
        <a className="inline-link" href={path + "&download=manifest"}>Download run manifest</a>
        <AnalysisDownloads base={path + "&download="} compact />
      </details>
      <label className="field">Add to the end of
        <select value={section} onChange={(e) => { setError(""); setSection(e.target.value); }}>
          <option value="">Choose a section</option>
          {sections.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>
      {preview.frequencyTable ? <>
        <label className="field">Editable table
          <select aria-describedby="frequency-privacy" value={table === "frequency" ? "frequency" : table ? "statistics" : "none"}
            onChange={e => {
              setError("");
              setTable(e.target.value === "frequency" ? "frequency" : e.target.value === "statistics");
            }}>
            <option value="none">No table</option>
            {preview.table && <option value="statistics">Summary statistics only</option>}
            <option value="frequency">Categories, counts and shares</option>
          </select>
        </label>
        <p id="frequency-privacy" className="notice warning">Category names and small counts can identify people.
          Check them before inserting the table. It will appear in draft history and in Word and PDF exports.</p>
      </> : preview.table && <label className="check-row">
        <input type="checkbox" checked={table === true} onChange={e => { setError(""); setTable(e.target.checked); }} />
        Include an editable statistics table</label>}
      {preview.frequencyTable === null && <p className="profile-field-note">
        {preview.frequencyCsv ? "The full table exceeds the manuscript limits. No categories have been inserted."
          : "The saved frequency table could not be verified. Review the original run in project data."}
      </p>}
      {preview.frequencyCsv && <p className="profile-field-note">
        <a className="inline-link" href={path + "&download=frequencies"}>Download frequency table (CSV)</a>
        {" "}with category labels, counts and shares only. Check for identifying labels or small groups before sharing.
      </p>}
      {selected && <div tabIndex={0} role="region" aria-label="Statistics preview" className="dataset-grid-scroll">
        <table className="dataset-table"><caption>{selected.caption}</caption>
          <thead><tr>{selected.rows[0].map((item, i) => <th key={i} scope="col">{item}</th>)}</tr></thead>
          <tbody>{selected.rows.slice(1).map(([label, ...cells], index) => <tr key={index}>
            <th scope="row">{label}</th>{cells.map((value, i) => <td key={i}>{value}</td>)}
          </tr>)}</tbody>
        </table>
      </div>}
      <p className="profile-field-note">{ready ? "This appends the summary, cautions and run reference after revision " + (version + 1) +
        ". Existing text stays in place. Check edited figures against the original run." : "Finish saving your current draft before inserting results."}</p>
      {error && <p role="alert" className="notice warning">{error}</p>}
      <div><button type="button" className="button primary" disabled={!ready || (!!table && !selected) || !sections.some(s => s.id === section)}
        onClick={() => {
          const message = onInsert(section, table);
          if (message) setError(message);
          else setDismissed(true);
        }}>Insert results into draft</button></div>
    </> : <p role="status">This completed run could not be opened for this manuscript. Choose a saved analysis from this project.</p>}
    <Link className="inline-link" href={projectPath(projectId, "data")}>Back to project data</Link>
  </section>;
}
