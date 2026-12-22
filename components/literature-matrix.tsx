"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { downloadSheet } from "@/lib/spreadsheet-csv";
import { Pencil } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { matrixFields, matrixLabels, matrixStatusLabels, type MatrixEntry, type MatrixField } from "@/lib/matrix-fields";
import { passagePath, sourcePath, type SavedSource } from "@/lib/workflow";
import { MatrixFieldEditor } from "@/components/matrix-field-editor";

const fieldKey = (sourceId: string, field: MatrixField) => sourceId + ":" + field;

export function LiteratureMatrix({ projectId, sources, suggestionsAvailable, onOpenLibrary }: {
  projectId: string;
  sources: SavedSource[];
  suggestionsAvailable: boolean;
  onOpenLibrary: () => void;
}) {
  const path = "/api/projects/" + projectId + "/matrix";
  const [fields, setFields] = useState<MatrixEntry[] | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [edit, setEdit] = useState<{ source: SavedSource; field: MatrixField } | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void requestJson<{ fields: MatrixEntry[] }>(path, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setFields(result.fields); })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not load the matrix.");
      });
    return () => controller.abort();
  }, [path, reload]);
  const byKey = new Map(fields?.map((entry) => [fieldKey(entry.source_id, entry.field), entry]));

  function save(entry: MatrixEntry) {
    setFields((previous) => [
      ...(previous ?? []).filter((field) => field.source_id !== entry.source_id || field.field !== entry.field), entry,
    ]);
    setNotice(matrixLabels[entry.field] + " saved.");
    setEdit(null);
  }

  async function loadField(sourceId: string, field: MatrixField) {
    const result = await requestJson<{ fields: MatrixEntry[] }>(path, { method: "GET" });
    setFields(result.fields);
    return result.fields.find((entry) => entry.source_id === sourceId && entry.field === field);
  }

  if (error) return <div className="notice warning">
    <p role="alert">{error}</p>
    <button type="button" className="button secondary" onClick={() => {
      setError(""); setReload((previous) => previous + 1);
    }}>Retry matrix</button>
  </div>;
  if (fields === null) return <p className="notice" role="status">Loading matrix…</p>;
  if (!sources.length) return <div className="panel empty-panel">
    <h2>No saved sources yet</h2><p>Save a source to compare its study details in the matrix.</p>
    <button className="button secondary" type="button" onClick={onOpenLibrary}>Go to Discover</button>
  </div>;

  const cells = sources.flatMap(source => matrixFields.map(field =>
    ({ source, field, entry: byKey.get(fieldKey(source.id, field)) })));
  const reviewed = cells.filter(({ entry }) => entry && entry.status !== "not-reviewed").length;
  const missing = cells.filter(({ entry }) => entry?.status === "recorded" && !(entry.text_id && entry.passage_no)).length;
  function exportMatrix() {
    downloadSheet("penpal-literature-matrix.csv", [
      ["Title", "Authors", "Year", "DOI", "Source ID", "Field", "Review status", "Detail", "Locator", "Passage", "Project link"],
      ...cells.map(({ source, field, entry }) => {
        const linked = entry?.text_id && entry.passage_no;
        const path = linked ? passagePath(projectId, { source_id: source.id, text_id: entry.text_id!, passage_no: entry.passage_no! })
          : sourcePath(projectId, source.id);
        return [source.title, source.authors.join(", "), source.year ?? "", source.doi ?? "", source.id, matrixLabels[field],
          entry?.status === "recorded" ? "Recorded" : matrixStatusLabels[entry?.status ?? "not-reviewed"],
          entry?.detail ?? "", entry?.locator ?? "", linked || "", window.location.origin + path];
      }),
    ]);
  }

  return <section aria-label="Compare saved sources">
    <div className="heading-actions">
      <div><h2>Literature matrix</h2>
        <p role="status">{reviewed} of {cells.length} fields reviewed · {missing} recorded without a passage</p>
        <p className="profile-field-note">Download the loaded sources and all seven fields. Evidence links require project access.</p>
      </div>
      <button className="button secondary" type="button" onClick={exportMatrix}>Download matrix CSV</button>
    </div>
    {notice && <p className="notice success" role="status">{notice}</p>}
    <div className="matrix-scroll" role="region" tabIndex={0} aria-label="Literature matrix, scroll to see study fields">
      <table className="matrix-table" role="table">
        <thead role="rowgroup"><tr role="row">
          <th scope="col" role="columnheader">Source</th>
          {matrixFields.map((field) => <th key={field} scope="col" role="columnheader">{matrixLabels[field]}</th>)}
        </tr></thead>
        <tbody role="rowgroup">{sources.map((source) => <tr key={source.id} role="row">
          <th scope="row" role="rowheader">
            <Link className="inline-link" href={sourcePath(projectId, source.id)}>{source.title}</Link>
            <small>{[source.authors[0], source.year].filter(Boolean).join(" · ")}</small>
          </th>
          {matrixFields.map((field) => {
            const entry = byKey.get(fieldKey(source.id, field));
            const linked = entry?.text_id && entry.passage_no ? {
              source_id: source.id, text_id: entry.text_id, passage_no: entry.passage_no,
            } : null;
            return <td key={field} role="cell">
              <span className="matrix-mobile-label" aria-hidden="true">{matrixLabels[field]}</span>
              <div className="matrix-cell">
                <p>{entry?.detail ?? matrixStatusLabels[entry?.status ?? "not-reviewed"]}</p>
                {entry?.status === "recorded" && (linked ? <Link className="inline-link" href={passagePath(projectId, linked)}>
                  Open passage {linked.passage_no}
                  <span className="sr-only"> for {matrixLabels[field].toLowerCase()} in {source.title}{entry.locator && ", " + entry.locator}</span>
                </Link> : <small>No evidence linked</small>)}
                {linked && entry?.locator && <small>{entry.locator}</small>}
                <button className="icon-button matrix-edit" type="button" onClick={() => { setNotice(""); setEdit({ source, field }); }}
                  aria-label={`Edit ${matrixLabels[field].toLowerCase()} for ${source.title}`}>
                  <Pencil size={15} aria-hidden="true" />
                </button>
              </div>
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {edit && <MatrixFieldEditor path={path} source={edit.source} field={edit.field} suggestionsAvailable={suggestionsAvailable}
      initial={byKey.get(fieldKey(edit.source.id, edit.field))} onClose={() => setEdit(null)}
      onSaved={save} onLoad={() => loadField(edit.source.id, edit.field)} />}
  </section>;
}
