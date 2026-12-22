"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import Link from "next/link";
import { projectPath } from "@/lib/workflow";
import { EttaAvatar } from "@/components/primitives";
import { analysisMetricLabels, explainAnalysis, formatAnalysisMetric, formatAnalysisNumber as numeric } from "@/lib/analysis-explanation";
import { analysisParameters, type AnalysisParameters } from "@/lib/analysis-job";
import { procedureLabels, type AnalysisRun, type AnalysisRunSummary } from "@/lib/analysis-run";
import { requestJson } from "@/lib/api-client";
import type { DatasetView } from "@/lib/dataset";

type History = { runs: AnalysisRunSummary[]; next: number | null; available: boolean };
type Procedure = AnalysisParameters["procedure"];
type RunResult = NonNullable<AnalysisRun["result"]>;
const procedures = Object.keys(procedureLabels) as Procedure[];
const stateLabels = { running: "Running", completed: "Completed", blocked: "Blocked", failed: "Failed" } as const;
const revisionLabel = (revision: number) => revision ? "Dataset revision " + revision : "Original dataset settings";
const timestamp = (time: string) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const message = (fault: unknown) => fault instanceof Error ? fault.message : "This analysis request could not be completed.";

function Chart({ chart }: { chart: NonNullable<RunResult["chart"]> }) {
  if (chart.type === "scatter") {
    if (!chart.points.length) return null;
    const x = chart.points.map(([value]) => value);
    const y = chart.points.map(([, value]) => value);
    const minX = Math.min(...x), minY = Math.min(...y), maxX = Math.max(...x), maxY = Math.max(...y);
    const position = (value: number, low: number, high: number) => high === low ? 50 : 2 + 96 * (value - low) / (high - low);
    return <figure className="form-stack">
      <figcaption>Scatter plot · {chart.yLabel} by {chart.xLabel} · {chart.pointsShown} of {chart.totalPoints} pairs shown</figcaption>
      <div className="analysis-scatter" aria-hidden="true">{chart.points.map(([a, b], index) =>
        <i key={index} style={{ left: `${position(a, minX, maxX)}%`, bottom: `${position(b, minY, maxY)}%` }} />)}</div>
      <p className="profile-field-note">Horizontal range {numeric(minX)} to {numeric(maxX)} · Vertical range {numeric(minY)} to {numeric(maxY)}</p>
    </figure>;
  }
  const values = chart.type === "bar" ? chart.categories : chart.bins.map(({ left, right, count }) =>
    ({ label: left === right ? numeric(left) : `${numeric(left)} to ${numeric(right)}`, count }));
  const maximum = Math.max(1, ...values.map(({ count }) => count));
  return <figure className="form-stack">
    <figcaption>{chart.type === "bar" ? "Frequency chart" : "Histogram"} · {chart.label}</figcaption>
    <ul className="analysis-bars">{values.map(({ label, count }, index) => <li key={index}>
      <span>{label}</span><span className="analysis-bar" style={{ "--bar-width": `${count / maximum * 100}%` } as CSSProperties} aria-hidden="true" />
      <span>{count}</span>
    </li>)}</ul>
  </figure>;
}

function RunDetails({ run, path, disabled, onRerun, headingRef, writingPath }: {
  writingPath?: string;
  run: AnalysisRun; path: string; disabled: boolean; onRerun: (trigger: HTMLButtonElement) => void; headingRef: Ref<HTMLHeadingElement>;
}) {
  const { result, manifest } = run;
  const explanation = explainAnalysis(run);
  return <section className="panel detail-panel form-stack" aria-label="Analysis run">
    <header className="heading-actions"><div>
      <h3 ref={headingRef} tabIndex={-1}>{procedureLabels[run.parameters.procedure]}</h3><p>{revisionLabel(run.dataset_revision)} · {timestamp(run.created_at)}</p>
    </div><strong>{stateLabels[run.status]}</strong></header>
    {run.status === "failed" && <p className="notice warning">{run.error_code === "expired" ? "The run expired before a result was recorded." : "The worker could not complete this run."}</p>}
    {result && manifest && <>
      {explanation.length > 0 && <section className="panel detail-panel form-stack" aria-label="Etta’s explanation">
        <h4 className="analysis-explanation-heading"><EttaAvatar />Etta’s explanation</h4>
        {explanation.map((line) => <p key={line}>{line}</p>)}
        <a href={`#analysis-provenance-${run.id}`} className="inline-link">View run provenance</a>
      </section>}
      {result.warnings.map(({ code, message }) => <p className="notice warning" key={code}>{message}</p>)}
      <dl className="profile-snapshot methods-mapping">
        <div><dt>Records used</dt><dd>{result.counts.usedRows} of {result.counts.totalRows}</dd></div>
        <div><dt>Missing records excluded</dt><dd>{result.counts.missingRows}</dd></div>
        <div><dt>Invalid records excluded</dt><dd>{result.counts.invalidRows}</dd></div>
        {result.counts.otherGroupRows > 0 && <div><dt>Other groups excluded</dt><dd>{result.counts.otherGroupRows}</dd></div>}
        {Object.entries(result.metrics).map(([key, value]) => <div key={key}><dt>{analysisMetricLabels[key] ?? key}</dt>
          <dd>{formatAnalysisMetric(key, value)}</dd></div>)}
      </dl>
      {result.tables.map((table) => <div className="dataset-grid-scroll" role="region" aria-label={table.title} tabIndex={0} key={table.id}>
        <table className="dataset-table"><caption>{table.title}</caption><thead><tr>{table.columns.map((name, index) => <th key={index} scope="col">{name}</th>)}</tr></thead>
          <tbody>{table.rows.map((cells, index) => <tr key={index}>{cells.map((cell, column) => <td key={column}>
            {typeof cell === "number" ? numeric(cell) : cell ?? "Unavailable"}</td>)}</tr>)}</tbody></table>
      </div>)}
      {result.chart && <Chart chart={result.chart} />}
      <details className="export-details" id={`analysis-provenance-${run.id}`}><summary>Assumptions and provenance</summary>
        <ul>{result.assumptions.map((item) => <li key={item}>{item}</li>)}</ul>
        <dl className="profile-snapshot">
          <div><dt>Run ID</dt><dd>{run.id}</dd></div><div><dt>Columns</dt><dd>{manifest.columns.map(({ name }) => name).join(" · ")}</dd></div>
          {run.parameters.procedure === "welch" && <div><dt>Comparison groups</dt><dd>{run.parameters.groups.map(String).join(" then ")}</dd></div>}
          {run.parameters.procedure === "one-sample-t" && <div><dt>Comparison mean</dt><dd>{numeric(run.parameters.nullMean)}</dd></div>}
          <div><dt>Runner version</dt><dd>{manifest.runnerVersion} · SciPy {manifest.packages.scipy}</dd></div>
          <div><dt>Original dataset SHA-256</dt><dd>{manifest.dataset.sha256}</dd></div>
          <div><dt>Run input SHA-256</dt><dd>{manifest.inputSha256}</dd></div>
        </dl>
      </details>
    </>}
    <div className="project-action-buttons analysis-export-actions">
      {writingPath && run.status === "completed" && result && manifest &&
        <Link className="button primary" href={writingPath}>Review for manuscript</Link>}
      {run.manifest && <a className="button secondary" href={`${path}?run=${run.id}&download=manifest`}>Download run manifest</a>}
      {run.manifest && <a className="button secondary" href={`${path}?run=${run.id}&download=package`}>Download reproducibility package</a>}
      {run.status !== "running" && <button className="button secondary" type="button" aria-disabled={disabled || undefined}
        onClick={(event) => { if (!disabled) onRerun(event.currentTarget); }}>Rerun same settings</button>}
    </div>
  </section>;
}

export function AnalysisWorkspace({ view, endpoint, dirty, writingProject }: { view: DatasetView; endpoint: string; dirty: boolean; writingProject?: string }) {
  const path = endpoint + "/analysis";
  const [history, setHistory] = useState<History>();
  const [historyError, setHistoryError] = useState("");
  const [historyRequest, setHistoryRequest] = useState(0);
  const [run, setRun] = useState<AnalysisRun>();
  const [reconnectingRun, setReconnectingRun] = useState<string>();
  const [procedure, setProcedure] = useState<Procedure>("descriptive");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [mean, setMean] = useState("");
  const [groupA, setGroupA] = useState("");
  const [groupB, setGroupB] = useState("");
  const [pendingMessage, setPendingMessage] = useState("");
  const [error, setError] = useState("");
  const attempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const follow = useRef<{ trigger: HTMLButtonElement; target: "result" | number } | null>(null);
  const runHeading = useRef<HTMLHeadingElement>(null);
  const historyList = useRef<HTMLUListElement>(null);
  const runId = run?.id;

  // A running result or the final page removes its trigger. Follow that action
  // only if focus stayed on the button until the response arrived.
  useLayoutEffect(() => {
    const request = follow.current;
    follow.current = null;
    if (!request) return;
    const { trigger, target } = request;
    if (document.activeElement !== trigger && (trigger.isConnected || document.activeElement !== document.body)) return;
    if (target === "result") runHeading.current?.focus();
    else historyList.current?.querySelectorAll("button")[target]?.focus();
  }, [run, history]);
  const active = run?.status === "running";
  const busy = Boolean(pendingMessage);
  const canStart = Boolean(history?.available && !busy && !active && !dirty);
  const historyLoading = !history && !historyError;
  const workerUnavailable = history?.available === false;
  const reconnecting = active && reconnectingRun === runId;
  const failureMessage = historyError || error;
  const historyMessage = historyLoading ? "Loading analysis history…" :
    workerUnavailable ? "The analysis worker is unavailable in this environment." : "";
  const runMessage = run ? `${procedureLabels[run.parameters.procedure]} · ${stateLabels[run.status]}.` : "";
  const reconnectingMessage = reconnecting ? "The latest run status is unavailable. PenPal will check again automatically." : "";
  const statusMessage = failureMessage ? "" : pendingMessage || reconnectingMessage || historyMessage || runMessage;
  const statusClass = !statusMessage ? "sr-only" : pendingMessage ? "notice" :
    reconnecting || workerUnavailable ? "notice warning" : historyLoading ? undefined : "sr-only";

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<History>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]) })
      .then((result) => { if (!controller.signal.aborted) setHistory(result); })
      .catch(() => { if (!controller.signal.aborted) setHistoryError("Analysis history could not load."); });
    return () => controller.abort();
  }, [path, historyRequest]);

  useEffect(() => {
    if (!active || !runId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await requestJson<{ run: AnalysisRun }>(`${path}?run=${runId}`,
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
        if (controller.signal.aborted) return;
        setReconnectingRun(undefined);
        setRun(response.run);
        if (response.run.status === "running") timer = setTimeout(() => void poll(), 1600);
        else setHistory((current) => current && { ...current, runs: current.runs.map((row) => row.id === runId ? response.run : row) });
      } catch {
        if (!controller.signal.aborted) {
          setReconnectingRun(runId);
          timer = setTimeout(() => void poll(), 3500);
        }
      }
    }
    timer = setTimeout(() => void poll(), 1600);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, path, runId]);

  const included = view.settings.flatMap((column, index) => column.included ? [{ ...column, id: index + 1 }] : []);
  const category = (type: string) => type === "text" || type === "boolean";
  const firstColumns = included.filter(({ type }) => procedure === "frequency" || (procedure === "chi-square" ? category(type) : type === "number"));
  const secondColumns = included.filter(({ type, id }) => String(id) !== first && (
    procedure === "chi-square" || procedure === "welch" ? category(type) : type === "number"));
  const grouped = procedure === "welch";
  const paired = grouped || procedure === "chi-square" || procedure === "paired-t" || procedure === "pearson" || procedure === "linear-regression";
  const booleanGroup = secondColumns.find(({ id }) => id === Number(second))?.type === "boolean";

  async function perform(progress: string, task: () => Promise<void>) {
    setPendingMessage(progress);
    setError("");
    try { await task(); }
    catch (fault) { setError(message(fault)); }
    finally { setPendingMessage(""); }
  }

  async function readRun(id: string, trigger?: HTMLButtonElement) {
    const result = await requestJson<{ run: AnalysisRun }>(`${path}?run=${id}`, { signal: AbortSignal.timeout(12_000) });
    if (trigger && document.activeElement === trigger) follow.current = { trigger, target: "result" };
    setReconnectingRun(undefined);
    setRun(result.run);
    return result.run;
  }

  function loadEarlierRuns(trigger: HTMLButtonElement) {
    if (busy || !history || history.next === null) return;
    void perform("Loading earlier runs…", async () => {
      const older = await requestJson<History>(`${path}?offset=${history.next}`, { signal: AbortSignal.timeout(12_000) });
      const known = new Set(history.runs.map(({ id }) => id));
      const added = older.runs.filter(({ id }) => !known.has(id));
      if (document.activeElement === trigger && (added.length || older.next === null)) {
        // If the final page entirely overlaps the current list, keep the last run in reach.
        follow.current = { trigger, target: added.length ? history.runs.length : history.runs.length - 1 };
      }
      setHistory((current) => current && { ...older, runs: [...current.runs, ...added] });
    });
  }

  function start(parameters: AnalysisParameters, revision = view.revision, trigger?: HTMLButtonElement) {
    if (!canStart) return;
    const key = JSON.stringify([revision, parameters]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const id = attempt.current.id;
    void perform("Starting analysis…", async () => {
      await requestJson<{ id: string }>(path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, revision, parameters }), signal: AbortSignal.timeout(20_000) });
      const saved = await readRun(id, trigger);
      setHistory((current) => current && { ...current, runs: [saved, ...current.runs.filter((row) => row.id !== id)] });
      attempt.current = undefined;
    });
  }

  function submit() {
    if (!canStart || !first || (paired && !second)) return;
    if (grouped && (!groupA || !groupB) || procedure === "one-sample-t" && !mean.trim()) {
      setError(grouped ? "Enter the two group values from the dataset." : "Enter a comparison mean.");
      return;
    }
    const parsed = analysisParameters.safeParse({ procedure, variables: paired ? [Number(first), Number(second)] : [Number(first)],
      ...(procedure === "one-sample-t" ? { nullMean: Number(mean) } : {}),
      ...(grouped ? { groups: booleanGroup ? [groupA === "true", groupB === "true"] : [groupA, groupB] } : {}) });
    if (parsed.success) start(parsed.data);
    else setError(parsed.error.issues[0]?.message ?? "Choose valid analysis variables.");
  }

  return <section className="panel detail-panel form-stack" aria-label="Statistical analysis">
    <h2>Statistical analysis</h2>
    <p>{revisionLabel(view.revision)} · Use the complete records for the selected columns.</p>
    {dirty && <p className="profile-field-note">Save the cleaning changes before starting a run.</p>}
    <p className={statusClass} role="status" aria-atomic="true">{statusMessage}</p>
    <p className={failureMessage ? "notice warning" : "sr-only"} role="alert" aria-atomic="true">{failureMessage}</p>
    {!history && historyError && <div><button className="button secondary" type="button" onClick={() => {
      setHistoryError("");
      setHistoryRequest((request) => request + 1);
    }}>Retry loading history</button></div>}
    {history?.available && <>
      <div className="methods-mapping">
        <label className="field">Analysis method<select value={procedure} disabled={busy} onChange={(event) => {
          const selected = procedures.find((value) => value === event.target.value);
          if (selected) { setProcedure(selected); setFirst(""); setSecond(""); setGroupA(""); setGroupB(""); setError(""); }
        }}>{procedures.map((value) => <option value={value} key={value}>{procedureLabels[value]}</option>)}</select></label>
        <label className="field">{procedure === "linear-regression" ? "Predictor column" : paired ? "First column" : "Analysis column"}
          <select value={first} disabled={busy} onChange={(event) => {
            setFirst(event.target.value);
            if (second === event.target.value) setSecond("");
          }}><option value="">Choose a column</option>{firstColumns.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
        </label>
        {paired && <label className="field">{grouped ? "Grouping column" : procedure === "linear-regression" ? "Outcome column" : "Second column"}
          <select value={second} disabled={busy} onChange={(event) => { setSecond(event.target.value); setGroupA(""); setGroupB(""); }}>
            <option value="">Choose a column</option>{secondColumns.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
        </label>}
        {procedure === "one-sample-t" && <label className="field">Comparison mean
          <input type="number" step="any" value={mean} disabled={busy} onChange={(event) => setMean(event.target.value)} />
        </label>}
        {grouped && [{ label: "First group", value: groupA, setValue: setGroupA }, { label: "Second group", value: groupB, setValue: setGroupB }]
          .map(({ label, value, setValue }) => <label className="field" key={label}>{label}{booleanGroup
            ? <select disabled={busy} value={value} onChange={(event) => setValue(event.target.value)}><option value="">Choose a value</option>
              <option value="true">True</option><option value="false">False</option></select>
            : <input maxLength={4000} disabled={busy} value={value} onChange={(event) => setValue(event.target.value)} />}</label>)}
      </div>
      {grouped && <p className="profile-field-note">Use the exact values from the grouping column. The test reports the first group mean minus the second.</p>}
      <div><button className="button primary" type="button" disabled={!first || (paired && !second) || dirty}
        aria-disabled={!canStart || undefined} onClick={submit}>Run analysis</button></div>
    </>}
    {run && <RunDetails run={run} path={path} headingRef={runHeading}
      writingPath={writingProject && !dirty && !busy ? projectPath(writingProject, "write") + "&dataset=" + view.dataset.id + "&run=" + run.id : undefined} disabled={!canStart} onRerun={(trigger) => start(run.parameters, run.dataset_revision, trigger)} />}
    {history && history.runs.length > 0 && <section className="form-stack" aria-label="Analysis history">
      <h3>Analysis history</h3>
      <ul ref={historyList} className="project-result-list">{history.runs.map((entry, index) => <li key={entry.id} className="guide-source">
        <div><strong>{procedureLabels[entry.parameters.procedure]}</strong><p>{stateLabels[entry.status]} · {revisionLabel(entry.dataset_revision)} · {timestamp(entry.created_at)}</p></div>
        <button className="button secondary" type="button" aria-disabled={busy || entry.id === runId || undefined}
          aria-label={`Open run ${index + 1} · ${procedureLabels[entry.parameters.procedure]} · ${revisionLabel(entry.dataset_revision)} · ${timestamp(entry.created_at)}`}
          onClick={(event) => {
            if (busy || entry.id === runId) return;
            const trigger = event.currentTarget;
            void perform("Opening saved analysis…", async () => { await readRun(entry.id, trigger); });
          }}>Open run</button>
      </li>)}</ul>
      {history.next !== null && <div><button type="button" className="button secondary" aria-disabled={busy || undefined}
        onClick={(event) => loadEarlierRuns(event.currentTarget)}>Earlier runs</button></div>}
    </section>}
  </section>;
}
