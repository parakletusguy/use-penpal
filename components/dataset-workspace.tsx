"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { Download, Upload } from "lucide-react";
import { AnalysisHelp } from "@/components/analysis-help";
import { AnalysisWorkspace } from "@/components/analysis-workspace";
import { requestJson } from "@/lib/api-client";
import { recoverDatasetImport } from "@/lib/dataset-recovery";
import { downloadSheet } from "@/lib/spreadsheet-csv";
import { datasetColumnLabel, datasetEditInput, datasetMaxBytes, datasetTypeLabels, datasetTypes,
  type DatasetColumnSetting, type DatasetSummary, type DatasetView } from "@/lib/dataset";

type DatasetList = {
  datasets: DatasetSummary[]; next: number | null;
  configured: { imports: boolean; analysis: boolean };
};
type DatasetResponse = { view: DatasetView };
const revisionLabel = (version: number) => version ? "Revision " + version : "Original settings";
const localNumber = new Intl.NumberFormat();
const errorText = (fault: unknown) => fault instanceof Error ? fault.message : "The dataset could not be opened.";
const timeout = () => AbortSignal.timeout(25_000);

function RowsPreview({ view }: { view: DatasetView }) {
  const visible = view.settings.flatMap((setting, index) => setting.included ? [{ index, name: datasetColumnLabel(setting) }] : []);
  return <section className="form-stack" aria-label="Data preview">
    <h3>Data preview</h3>
    <p className="profile-field-note">First {view.preview.length} of {localNumber.format(view.dataset.row_count)} data rows. Row numbers refer to the source file.</p>
    <div className="dataset-grid-scroll" role="region" aria-label="Preview table" tabIndex={0}>
      <table className="dataset-table">
        <thead><tr><th scope="col">Row</th>{visible.map(({ index, name }) => <th key={index} scope="col">{name}</th>)}</tr></thead>
        <tbody>{view.preview.map(({ row, values }) => <tr key={row}>
          <th scope="row">{row}</th>
          {visible.map(({ index }) => {
            const cell = values[index];
            return <td key={index}>{cell.state === "missing" ? <span className="badge neutral">Missing</span>
              : cell.state === "invalid" ? <><span className="badge warning">Invalid</span> {cell.display}</> : cell.display}</td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function DataQuality({ view, column, busy, source, inspect }: {
  view: DatasetView; column: number; busy: boolean; source: "saved" | "preview" | "pending"; inspect: (index: number) => void;
}) {
  const [issuesOnly, setIssuesOnly] = useState(false);
  const included = view.settings.filter((setting) => setting.included).length;
  const columns = view.dictionary.map((entry, index) => ({ entry, setting: view.settings[index], index }));
  const visible = issuesOnly ? columns.filter(({ entry }) => entry.missing || entry.invalid) : columns;
  const isPreview = source === "preview";

  function downloadDictionary() {
    const filename = "dataset-" + view.dataset.id + "-revision-" + view.revision + (isPreview ? "-preview" : "") + "-dictionary.csv";
    downloadSheet(filename, [
      ["Base revision", "Settings", "Rows", "Column", "Source header", "Column name", "Inferred type", "Column type",
        "Included", "Trim text", "Missing-value codes", "Missing", "Invalid", "Unit"],
      ...columns.map(({ entry, setting }) => [
        view.revision, isPreview ? "Unsaved preview" : "Saved", view.dataset.row_count, entry.column, entry.original, setting.name,
        datasetTypeLabels[entry.type], datasetTypeLabels[setting.type], setting.included, setting.trimText,
        setting.missingTokens.join("\n"), entry.missing, entry.invalid, setting.unit ?? "",
      ]),
    ]);
  }

  return <section className="dataset-quality form-stack" aria-label="Data quality">
    <div>
      <h3>Data quality</h3>
      <p>{localNumber.format(view.dataset.row_count)} rows · {included} of {columns.length} columns included · {columns.length - included} excluded</p>
      <p className="profile-field-note" role="status">{source === "pending"
        ? "Counts reflect the saved settings. Preview or save your changes to update the dictionary."
        : isPreview ? "Unsaved preview. The cleaned CSV still uses the saved settings."
        : view.revision !== view.latestVersion ? "Read-only revision. Restore these settings to edit a new revision."
        : "Saved settings"}</p>
    </div>
    <div className="project-action-buttons analysis-export-actions">
      <label className="check"><input type="checkbox" checked={issuesOnly} onChange={(event) => setIssuesOnly(event.target.checked)} />
        Only columns with missing or invalid values
      </label>
      <button type="button" className="button secondary" disabled={busy || source === "pending"} onClick={downloadDictionary}>
        <Download size={17} aria-hidden="true" />Download dictionary CSV
      </button>
    </div>
    <div>
      <p role="status" className="profile-field-note">{visible.length
        ? `Showing ${visible.length} of ${columns.length} columns.`
        : "No missing or invalid values."} The dictionary CSV includes all columns and no data rows.</p>
      {visible.length > 0 && <div className="dataset-grid-scroll" role="region" aria-label="Column quality table" tabIndex={0}>
        <table className="dataset-table" aria-label="Column quality">
          <thead><tr><th scope="col">Column</th><th scope="col">Missing</th><th scope="col">Invalid</th></tr></thead>
          <tbody>{visible.map(({ entry, setting, index }) => <tr key={entry.column}>
            <th scope="row"><button type="button" className="text-button" disabled={busy}
              aria-current={column === index ? "true" : undefined} onClick={() => inspect(index)}>
              <span className="sr-only">Inspect </span>{datasetColumnLabel(setting)}
            </button>
              <span>{datasetTypeLabels[setting.type]} · {setting.included ? "Included" : "Excluded"}</span>
            </th>
            <td>{localNumber.format(entry.missing)}</td>
            <td>{localNumber.format(entry.invalid)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </div>
  </section>;
}

function ColumnSettings({ view, column, setColumn, setting, onChange, busy, selector }: {
  view: DatasetView; column: number; busy: boolean; selector: RefObject<HTMLSelectElement | null>;
  setColumn: (index: number) => void; setting: DatasetColumnSetting; onChange: (change: Partial<DatasetColumnSetting>) => void;
}) {
  const entry = view.dictionary[column];
  const unitHelp = useId();
  return <section className="form-stack" aria-label="Data dictionary">
    <h3>Data dictionary</h3>
    <label className="field">Column to inspect
      <select ref={selector} value={column} disabled={busy} onChange={(event) => setColumn(Number(event.target.value))}>
        {view.dictionary.map(({ column, original }, index) => <option key={column} value={index}>
          {datasetColumnLabel(view.settings[index])} · Column {column}{!original ? " (blank header)" : ""}</option>)}
      </select>
    </label>
    <p>Source header · {entry.original || "Blank"} · Inferred type {datasetTypeLabels[entry.type]}</p>
    <p role="status">{localNumber.format(entry.missing)} missing · {localNumber.format(entry.invalid)} invalid</p>
    {entry.examples.length > 0 && <ul className="methods-issues">{entry.examples.map(({ row, value, reason }) =>
      <li key={row}>Row {row} · {reason} · {value}</li>)}</ul>}
    <fieldset className="form-stack" disabled={busy || view.revision !== view.latestVersion}>
      <div className="methods-mapping">
        <label className="field">Column name
          <input maxLength={180} value={setting.name} onChange={(event) => onChange({ name: event.target.value })} />
        </label>
        <label className="field">Column type
          <select value={setting.type} onChange={(event) => {
            const type = datasetTypes.find((value) => value === event.target.value);
            if (type) onChange({ type });
          }}>{datasetTypes.map((value) => <option key={value} value={value}>{datasetTypeLabels[value]}</option>)}</select>
        </label>
        <label className="field">Missing-value codes
          <textarea rows={2} maxLength={1296} value={setting.missingTokens.join("\n")}
            onChange={(event) => onChange({ missingTokens: event.target.value.split("\n") })} />
          <span className="profile-field-note">One exact value per line. Blank cells are counted as missing.</span>
        </label>
      </div>
      {setting.type === "number" && <div className="field">
        <label htmlFor={unitHelp + "-input"}>Measurement unit (optional)</label>
        <input id={unitHelp + "-input"} aria-describedby={unitHelp} maxLength={32} value={setting.unit ?? ""}
          onChange={event => onChange({ unit: event.target.value })} />
        <p className="profile-field-note" id={unitHelp}>Enter the unit used in the data, such as kg or minutes. PenPal displays your label without converting values. Changing the column type clears the unit.</p>
      </div>}
      <label className="check-row"><input type="checkbox" checked={setting.included}
        onChange={(event) => onChange({ included: event.target.checked })} />Keep this column in the dataset</label>
      {setting.type === "text" && <label className="check-row"><input type="checkbox" checked={setting.trimText}
        onChange={(event) => onChange({ trimText: event.target.checked })} />Trim leading and trailing spaces</label>}
    </fieldset>
  </section>;
}

export function DatasetWorkspace({ projectId, completedStudy }: { projectId: string; completedStudy: boolean }) {
  const path = "/api/projects/" + projectId + "/datasets";
  const [collection, setCollection] = useState<DatasetList>();
  const [view, setView] = useState<DatasetView>();
  const [preview, setPreview] = useState<DatasetView>();
  const [settings, setSettings] = useState<DatasetColumnSetting[]>([]);
  const [column, setColumn] = useState(0);
  const [file, setFile] = useState<File>();
  const [sheets, setSheets] = useState<string[]>();
  const [sheet, setSheet] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const columnSelector = useRef<HTMLSelectElement>(null);
  const operation = useRef<{ key: string; id: string } | null>(null);
  const endpoint = view ? path + "/" + view.dataset.id : "";
  const historical = Boolean(view && view.revision !== view.latestVersion);
  const changed = Boolean(view && JSON.stringify(settings) !== JSON.stringify(view.settings));

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<DatasetList>(path, { signal: AbortSignal.any([controller.signal, timeout()]) })
      .then((result) => { if (!controller.signal.aborted) setCollection(result); })
      .catch((fault: unknown) => { if (!controller.signal.aborted) setError(errorText(fault)); });
    return () => controller.abort();
  }, [path]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (fault) { setError(errorText(fault)); }
    finally { setBusy(false); }
  }

  function open(result: DatasetView) {
    if (view?.dataset.id !== result.dataset.id) setColumn(0);
    setSettings(result.settings);
    setView(result);
    setPreview(undefined);
  }

  async function openDataset(id: string, version?: number) {
    const result = await requestJson<DatasetResponse>(path + "/" + id + (version === undefined ? "" : "?version=" + version), { signal: timeout() });
    open(result.view);
  }

  const retry = useRef<HTMLButtonElement>(null);
  const focusAfterCheck = useRef(false);
  useEffect(() => {
    if (!busy && focusAfterCheck.current) {
      focusAfterCheck.current = false;
      (retry.current ?? input.current)?.focus();
    }
  }, [busy]);

  const canImport = collection?.configured?.imports === true;
  const paused = !canImport || !collection?.configured?.analysis;
  const availability = !collection
    ? error ? "File import and analysis could not be checked." : "Checking file import and analysis…"
    : !canImport ? "File scanning is unavailable. New imports are paused. You can still open saved datasets."
    : paused ? "Analysis is unavailable. You can still import and clean data." : "";

  async function checkAgain() {
    focusAfterCheck.current = true;
    const result = await requestJson<DatasetList>(path, { signal: timeout() });
    setCollection(current => current ? { ...current, configured: result.configured } : result);
    if (result.configured?.imports && result.configured.analysis) {
      setNotice("You can now choose a dataset to import.");
    } else if (collection && canImport === Boolean(result.configured?.imports)) {
      setNotice(canImport ? "Analysis is still unavailable." : "Scanning is still unavailable.");
    }
  }

  function upload() {
    if (!file || !canImport) return;
    if (file.size > datasetMaxBytes) { setError("Choose a file up to 3 MB."); return; }
    void run(async () => {
      const response = await requestJson<{ dataset: DatasetSummary } | { sheets: string[] }>(path, { method: "POST", body: file,
        headers: { "Content-Type": "application/octet-stream", "X-PenPal-File-Name": encodeURIComponent(file.name),
          ...(sheet ? { "X-PenPal-Worksheet": sheet } : {}) }, signal: timeout() })
        .catch((fault: unknown) => recoverDatasetImport(fault, file, sheet ? sheets?.[Number(sheet)] : undefined, async () => {
          setNotice("Checking saved datasets for this file…");
          try { return (await requestJson<DatasetList>(path, { signal: timeout() })).datasets; }
          finally { setNotice(""); }
        }));
      if ("sheets" in response) { setSheets(response.sheets); return; }
      const { dataset } = response;
      setCollection((current) => current ? { ...current, datasets: [dataset, ...current.datasets.filter(({ id }) => id !== dataset.id)] }
        : current);
      if (input.current) input.current.value = "";
      setFile(undefined);
      setSheets(undefined);
      setSheet("");
      try { await openDataset(dataset.id); }
      catch {
        setError("The dataset is saved. Open it from Saved datasets when your connection is available.");
        return;
      }
      setNotice("recovered" in response
        ? "Opened the matching saved dataset after the connection was interrupted."
        : "Dataset opened. The original file is available to download.");
    });
  }

  function changeColumn(change: Partial<DatasetColumnSetting>) {
    setSettings(values => values.map((value, index) => {
      if (index !== column) return value;
      const next = { ...value, ...change };
      if (next.type !== "number" || !next.unit?.trim()) delete next.unit;
      return next;
    }));
    setPreview(undefined);
    setNotice("");
  }

  function update(action: "preview" | "save", restore = false) {
    if (!view) return;
    const columns = settings.map(({ unit, ...value }) => ({
      ...value, ...(unit ? { unit: unit.trim() } : {}),
      missingTokens: value.missingTokens.map((token) => token.trim()).filter(Boolean),
    }));
    const payload = { action, settings: columns, version: view.latestVersion, restoredFrom: restore ? view.revision : null };
    const key = JSON.stringify([endpoint, payload]);
    if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() };
    const parsed = datasetEditInput.safeParse({ ...payload, operationId: operation.current.id });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Review the cleaning settings."); return; }
    void run(async () => {
      const result = await requestJson<DatasetResponse>(endpoint, { method: "PATCH", signal: timeout(),
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(parsed.data) });
      if (action === "preview") { setPreview(result.view); setNotice("Preview updated. Save to record the cleaning settings."); }
      else { open(result.view); setNotice(restore ? "Settings restored in a new cleaning revision." : "Cleaning revision saved."); }
      operation.current = null;
    });
  }

  const inspected = preview ?? view;
  return <section className="form-stack">
    <header className="page-heading"><h1>Data</h1><p>Import, inspect, and clean research datasets.</p></header>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    <section className="panel detail-panel form-stack" aria-label="Import a dataset">
      <h2>Import a dataset</h2>
      {availability && <p role="status" className={collection ? "notice warning" : "profile-field-note"}>{availability}</p>}
      {paused && (collection || error || busy) && <div><button ref={retry} type="button" className="button secondary" disabled={busy}
        onClick={() => void run(checkAgain)}>Check again</button></div>}
      <label className="field">CSV or Excel file
        <input type="file" ref={input} accept=".csv,.xlsx" disabled={busy || !canImport} onChange={(event) => {
          setFile(event.currentTarget.files?.[0]); setSheets(undefined); setSheet("");
        }} />
        <span className="profile-field-note">UTF-8 CSV or XLSX, up to 3 MB. Put column headers in the first row.</span>
      </label>
      {sheets && <label className="field">Worksheet
        <select value={sheet} disabled={busy || !canImport} onChange={(event) => setSheet(event.target.value)}>
          <option value="">Choose a worksheet</option>{sheets.map((name, index) => <option key={index} value={index}>{name}</option>)}
        </select>
      </label>}
      <div><button type="button" className="button primary" disabled={busy || !canImport || !file || Boolean(sheets && !sheet)} onClick={upload}>
        <Upload size={17} aria-hidden="true" />Import dataset</button></div>
    </section>
    <section className="panel detail-panel form-stack" aria-label="Saved datasets">
      <h2>Saved datasets</h2>
      {!collection && !error && <p role="status">Loading datasets…</p>}
      {collection?.datasets.length === 0 && <p>{canImport ? "Import a file to open its data dictionary." : "No saved datasets yet."}</p>}
      {collection && collection.datasets.length > 0 && <ul className="project-result-list">{collection.datasets.map((dataset) =>
        <li key={dataset.id} className="guide-source">
          <div><strong>{dataset.file_name}</strong><p>{dataset.sheet_name ? dataset.sheet_name + " · " : ""}
            {localNumber.format(dataset.row_count)} rows · {dataset.column_count} columns</p></div>
          <button type="button" className="button secondary" disabled={busy} aria-label={"Open " + dataset.file_name + (dataset.sheet_name ? " · " + dataset.sheet_name : "")}
            onClick={() => void run(() => openDataset(dataset.id))}>Open</button>
        </li>)}</ul>}
      {collection?.next != null && <div><button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => {
        const result = await requestJson<DatasetList>(path + "?offset=" + collection.next, { signal: timeout() });
        const known = new Set(collection.datasets.map(({ id }) => id));
        setCollection({ ...result, datasets: [...collection.datasets, ...result.datasets.filter(({ id }) => !known.has(id))], next: result.next });
      })}>Earlier datasets</button></div>}
    </section>
    {view && inspected && settings[column] && <section className="panel detail-panel form-stack" aria-label="Dataset inspection">
      <header className="heading-actions"><div><h2>{view.dataset.file_name}</h2>
        <p>{view.dataset.sheet_name ? view.dataset.sheet_name + " · " : ""}{revisionLabel(view.revision)}{preview ? " · Unsaved preview" : ""}</p></div>
        <div className="project-action-buttons">
          <a className="button secondary" href={endpoint + "?download=1"}><Download size={17} aria-hidden="true" />Download original</a>
          <a className="button secondary" href={endpoint + "?download=cleaned&version=" + view.revision}>Download cleaned CSV</a>
        </div>
      </header>
      <details className="export-details"><summary>Dataset provenance</summary>
        <dl className="profile-snapshot"><div><dt>Original SHA-256</dt><dd>{view.dataset.sha256}</dd></div>
          <div><dt>Import date</dt><dd>{view.dataset.created_at.slice(0, 10)}</dd></div>
          <div><dt>Parser version</dt><dd>{view.dataset.parser_version}</dd></div></dl>
      </details>
      {view.notices.map((item) => <p className="notice warning" key={item}>{item}</p>)}
      {view.history.length > 0 && <label className="field">Cleaning revision
        <select value={view.revision} disabled={busy} onChange={(event) => {
          const version = Number(event.target.value);
          void run(() => openDataset(view.dataset.id, version));
        }}>
          {[...view.history, { version: 0, restored_from: null }].map((item) => <option key={item.version} value={item.version}>
            {revisionLabel(item.version)}{item.restored_from !== null ? " · Restored from " + revisionLabel(item.restored_from) : ""}
            {item.version === view.latestVersion ? " · Current" : ""}</option>)}
        </select>
      </label>}
      <DataQuality key={view.dataset.id} view={inspected} column={column} busy={busy}
        source={preview ? "preview" : changed ? "pending" : "saved"} inspect={(index) => {
          setColumn(index);
          requestAnimationFrame(() => columnSelector.current?.focus());
        }} />
      <ColumnSettings view={inspected} column={column} setColumn={setColumn} setting={settings[column]}
        onChange={changeColumn} busy={busy} selector={columnSelector} />
      <div className="project-action-buttons">
        {historical ? <button type="button" className="button primary" disabled={busy} onClick={() => update("save", true)}>Restore these settings</button>
          : <><button type="button" className="button secondary" disabled={busy || !changed} onClick={() => update("preview")}>Preview changes</button>
            <button type="button" className="button primary" disabled={busy || !changed} onClick={() => update("save")}>Save cleaning revision</button></>}
        {changed && !preview && <p className="profile-field-note">The data preview shows the saved revision.</p>}
      </div>
      <RowsPreview view={inspected} />
    </section>}
    {view && <AnalysisWorkspace key={view.dataset.id + ":" + view.revision} view={view} endpoint={endpoint} writingProject={completedStudy ? projectId : undefined} dirty={busy || changed} />}
    <AnalysisHelp />
  </section>;
}
