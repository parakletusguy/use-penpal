"use client";

import { useId, useState } from "react";
import { Node, type Editor, type NodeViewProps } from "@tiptap/core";
import type { DOMOutputSpec } from "@tiptap/pm/model";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { Modal } from "@/components/primitives";
import { barFigureProblem, barRatios, figureMaxRows, manuscriptTableAttrs, tableMaxCaptionLength, tableMaxCellLength, tableMaxColumns, tableMaxRows,
  type ManuscriptTableAttrs } from "@/lib/manuscript-table";

const blankTable: ManuscriptTableAttrs = { caption: "", firstRowHeader: true, rows: [["", ""], ["", ""]] };

export function ManuscriptTableContent({ table }: { table: ManuscriptTableAttrs }) {
  const bars = barRatios(table);
  const header = table.firstRowHeader ? table.rows[0] : undefined;
  const rows = header ? table.rows.slice(1) : table.rows;
  return <div className="manuscript-table-scroll" role="region" aria-label={table.caption || "Manuscript table"} tabIndex={0}>
    <table className={bars ? "manuscript-data-table manuscript-bars" : "manuscript-data-table"}>
      {table.caption && <caption>{bars && <span className="sr-only">Bar figure. </span>}{table.caption}</caption>}
      {header && <thead><tr>{header.map((cell, index) => <th scope="col" key={index}>{cell}</th>)}</tr></thead>}
      <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, column) => bars && column === 0
        ? <th scope="row" key={column}>{cell}</th>
        : <td key={column}>{cell}{bars && <span className="manuscript-bar" aria-hidden="true" style={{ width: bars[index] * 100 + "%" }} />}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

function TableNodeView({ editor, node, extension, getPos }: NodeViewProps) {
  const parsed = manuscriptTableAttrs.safeParse(node.attrs);
  if (!parsed.success) return <NodeViewWrapper contentEditable={false}>Table could not be displayed.</NodeViewWrapper>;
  const table = parsed.data;
  return <NodeViewWrapper className="manuscript-table-node" contentEditable={false}>
    <ManuscriptTableContent table={table} />
    <button className="text-button inline-link" type="button" onClick={() => {
      const position = getPos();
      if (typeof position === "number") extension.options.onEdit(editor, position, table);
    }}>{table.figure ? "Edit figure" : "Edit table"}{table.caption && <span className="sr-only"> {table.caption}</span>}</button>
  </NodeViewWrapper>;
}

export const ManuscriptTable = Node.create<{ onEdit: (editor: Editor, position: number, table: ManuscriptTableAttrs) => void }>({
  name: "manuscriptTable", group: "block", atom: true,
  addOptions: () => ({ onEdit: () => undefined }),
  addAttributes: () => ({
    caption: { default: "", rendered: false }, firstRowHeader: { default: true, rendered: false },
    rows: { default: blankTable.rows, rendered: false }, figure: { default: null, rendered: false },
  }),
  parseHTML: () => [{ tag: "table[data-penpal-table]", getAttrs(element) {
    const table = element as HTMLTableElement;
    const parsed = manuscriptTableAttrs.safeParse({ figure: table.dataset.figure === "bar" ? "bar" : null,
      caption: table.caption?.textContent ?? "", firstRowHeader: Boolean(table.tHead?.rows.length),
      rows: Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.textContent ?? "")) });
    return parsed.success ? parsed.data : false;
  } }],
  renderHTML({ node }) {
    const table = manuscriptTableAttrs.parse(node.attrs);
    const head = table.firstRowHeader ? table.rows[0] : undefined;
    const body = head ? table.rows.slice(1) : table.rows;
    const children: DOMOutputSpec[] = [];
    if (table.caption) children.push(["caption", table.caption]);
    if (head) children.push(["thead", ["tr", ...head.map((cell): DOMOutputSpec => ["th", { scope: "col" }, cell])]]);
    children.push(["tbody", ...body.map((row): DOMOutputSpec => ["tr", ...row.map((cell): DOMOutputSpec => ["td", cell])])]);
    return ["table", { "data-penpal-table": "", "data-figure": table.figure ?? null }, ...children];
  },
  addNodeView: () => ReactNodeViewRenderer(TableNodeView),
});

export function ManuscriptTableDialog({ initial, startFigure, onClose, onSave }: {
  startFigure?: boolean;
  initial?: ManuscriptTableAttrs; onClose: () => void; onSave: (table: ManuscriptTableAttrs | null) => string | null;
}) {
  const prefix = useId();
  const [table, setTable] = useState<ManuscriptTableAttrs>(initial ?? (startFigure
    ? { ...blankTable, figure: "bar", rows: [["", ""], ["", ""], ["", ""]] } : blankTable));
  const figure = table.figure === "bar";
  const problem = figure ? barFigureProblem(table) : undefined;
  const kind = figure ? "figure" : "table";
  const [error, setError] = useState("");
  function save(attrs: ManuscriptTableAttrs | null) {
    if (attrs && problem) return;
    const message = onSave(attrs);
    if (message) setError(message);
  }
  const columns = table.rows[0].length;
  return <Modal title={(initial ? "Edit manuscript " : "Insert manuscript ") + kind} onClose={onClose}>
    {error && <p className="notice warning" role="alert">{error}</p>}
    <form className="form-stack" onSubmit={(event) => { event.preventDefault(); save(table); }}>
      <div className="field">
        <label htmlFor={prefix + "-caption"}>{figure ? "Figure caption" : "Caption (optional)"}</label>
        <input id={prefix + "-caption"} required={figure} maxLength={tableMaxCaptionLength} value={table.caption}
          onChange={(event) => setTable((current) => ({ ...current, caption: event.target.value }))} />
      </div>
      {columns === 2 && table.firstRowHeader && <label className="export-confirmation">
        <input type="checkbox" checked={figure} onChange={(event) =>
          setTable({ ...table, figure: event.target.checked ? "bar" : null })} />Show as a bar figure
      </label>}
      {figure ? <p>Use the first row for the category and measure names. Compare one measure across up to {figureMaxRows} categories.
        Bars start at zero and scale to the largest value. Word and PDF keep the exact values alongside the bars.</p>
        : <label className="export-confirmation"><input type="checkbox" checked={table.firstRowHeader}
        onChange={(event) => setTable((current) => ({ ...current, firstRowHeader: event.target.checked }))} />Use the first row as a header</label>}
      <div className="project-action-buttons">
        <button className="button secondary" type="button" disabled={table.rows.length >= (figure ? figureMaxRows + 1 : tableMaxRows)} onClick={() =>
          setTable((current) => ({ ...current, rows: [...current.rows, current.rows[0].map(() => "")] }))}>Add row</button>
        <button className="button secondary" type="button" disabled={figure || columns >= tableMaxColumns} onClick={() =>
          setTable((current) => ({ ...current, rows: current.rows.map((row) => [...row, ""]) }))}>Add column</button>
        <button className="button secondary" type="button" disabled={table.rows.length <= (figure ? 2 : 1)} onClick={() =>
          setTable((current) => ({ ...current, rows: current.rows.slice(0, -1) }))}>Remove last row</button>
        <button className="button secondary" type="button" disabled={figure || columns <= 1} onClick={() =>
          setTable((current) => ({ ...current, rows: current.rows.map((row) => row.slice(0, -1)) }))}>Remove last column</button>
      </div>
      <div className="manuscript-table-scroll" role="region" aria-label="Table cells" tabIndex={0}>
        <table className="manuscript-data-table table-fields" aria-label="Editable table cells"><tbody>
          {table.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>
            <textarea aria-label={`Row ${index + 1}, column ${column + 1}`} rows={figure ? 1 : 2} maxLength={tableMaxCellLength}
              inputMode={figure && index && column ? "decimal" : "text"}
              placeholder={figure ? (index ? (column ? "Value" : "Category") : (column ? "Measure and unit" : "Group name")) : undefined} value={cell}
              onChange={(event) => setTable((current) => ({ ...current, rows: current.rows.map((cells, r) => r === index
                ? cells.map((value, c) => c === column ? event.target.value : value) : cells) }))} />
          </td>)}</tr>)}
        </tbody></table>
      </div>
      {figure && (problem ? <p className="notice" role="status">{problem}</p> :
        <div className="form-stack"><h3>Figure preview</h3><ManuscriptTableContent table={table} /></div>)}
      <div className="dialog-actions">
        {initial && <button className="button secondary" type="button" onClick={() => save(null)}>{initial.figure ? "Remove figure" : "Remove table"}</button>}
        <button className="button primary" type="submit" disabled={!!problem}>{(initial ? "Save " : "Insert ") + kind}</button>
      </div>
    </form>
  </Modal>;
}
