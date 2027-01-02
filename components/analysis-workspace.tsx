"use client";

import { AnalysisDownloads } from "@/components/analysis-downloads";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type Ref } from "react";
import Link from "next/link";
import { projectPath } from "@/lib/workflow";
import { EttaAvatar } from "@/components/primitives";
import { analysisMetricLabels, explainAnalysis, formatAnalysisMetric, formatAnalysisNumber as numeric } from "@/lib/analysis-explanation";
import { analysisParameters, pairedUnitProblem, type AnalysisParameters } from "@/lib/analysis-job";
import { analysisColumns, analysisGuide, engineOnline, matchesRunEngine, supportsMethod, type AnalysisEngine } from "@/lib/analysis-guide";
import { procedureLabels, type AnalysisRun, type AnalysisRunSummary } from "@/lib/analysis-run";
import { matchesAnalysisReference, parseAnalysisReference, type AnalysisReference } from "@/lib/analysis-reference";
import { prepareResults } from "@/lib/analysis-writing";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import type { DatasetView } from "@/lib/dataset";

type History = { runs: AnalysisRunSummary[]; next: number | null; available: boolean; jamoviAvailable?: boolean };
const engineNames = { python: "Python", jamovi: "jamovi" };
const engines: AnalysisEngine[] = ["python", "jamovi"];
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

function ManuscriptReference({ source }: { source: string }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [notice, setNotice] = useState("");

  async function copyReference(trigger: HTMLButtonElement) {
    try {
      await navigator.clipboard.writeText(source);
      setNotice("Run reference copied.");
    } catch {
      if (document.activeElement === trigger) {
        field.current?.focus();
        field.current?.select();
      }
      setNotice("Copy the reference manually from the field above.");
    }
  }

  return <section className="form-stack" aria-label="Manuscript reference">
    <label className="field">Run reference
      <textarea readOnly ref={field} rows={3} value={source} />
    </label>
    <p className="profile-field-note">Writing your own Results? Paste this line in a separate paragraph after the figures it describes.</p>
    <div className="project-action-buttons analysis-export-actions">
      <button className="button secondary" type="button" onClick={event => void copyReference(event.currentTarget)}>Copy run reference</button>
      <span role="status">{notice}</span>
    </div>
  </section>;
}

function RunDetails({ run, path, disabled, offline, onRerun, headingRef, writingPath, view }: {
  writingPath?: string; view: DatasetView; offline: boolean;
  run: AnalysisRun; path: string; disabled: boolean; onRerun: (trigger: HTMLButtonElement) => void; headingRef: Ref<HTMLHeadingElement>;
}) {
  const { result, manifest } = run;
  const engine = engineNames[run.parameters.engine ?? "python"];
  const explanation = explainAnalysis(run);
  const preview = prepareResults(run, view.dataset.id);
  return <section className="panel detail-panel form-stack" aria-label="Analysis run">
    <header className="heading-actions"><div>
      <h3 ref={headingRef} tabIndex={-1}>{procedureLabels[run.parameters.procedure]}</h3><p>{engine} · {revisionLabel(run.dataset_revision)} · {timestamp(run.created_at)}</p>
    </div><strong>{stateLabels[run.status]}</strong></header>
    {run.dataset_revision !== view.revision && <p className="notice warning">
      This run used a different dataset revision. Rerunning it uses that saved revision and keeps the current dataset view open.
    </p>}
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
          <div><dt>Runner version</dt><dd>{engine} · {manifest.runnerVersion}</dd></div>
          <div><dt>Runtime and packages</dt><dd>{"jmv" in manifest.packages
            ? `R ${manifest.packages.r} · jmv ${manifest.packages.jmv} · jmvcore ${manifest.packages.jmvcore} · jsonlite ${manifest.packages.jsonlite} · digest ${manifest.packages.digest}`
            : `Python ${manifest.packages.python} · NumPy ${manifest.packages.numpy} · SciPy ${manifest.packages.scipy}`}</dd></div>
          <div><dt>Original dataset SHA-256</dt><dd>{manifest.dataset.sha256}</dd></div>
          <div><dt>Run input SHA-256</dt><dd>{manifest.inputSha256}</dd></div>
        </dl>
      </details>
    </>}
    {preview && <ManuscriptReference key={run.id} source={preview.source} />}
    {run.status !== "running" && <p className="profile-field-note" id="analysis-rerun-help">{offline
      ? `The ${engine} worker is unavailable. Rerunning requires the original engine.`
      : `Rerunning keeps this run’s ${engine} engine and saved settings.`}</p>}
    <div className="project-action-buttons analysis-export-actions">
      {writingPath && preview &&
        <Link className="button primary" href={writingPath}>Review for manuscript</Link>}
      {run.manifest && <a className="button secondary" href={`${path}?run=${run.id}&download=manifest`}>Download run manifest</a>}
      {run.manifest && <AnalysisDownloads base={`${path}?run=${run.id}&download=`} frequencyCsv={preview?.frequencyCsv} />}
      {run.status !== "running" && <button className="button secondary" type="button" aria-disabled={disabled || offline || undefined}
        aria-describedby="analysis-rerun-help" onClick={(event) => { if (!disabled && !offline) onRerun(event.currentTarget); }}>Rerun same settings</button>}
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
  const [engine, setEngine] = useState<AnalysisEngine>("python");
  const [procedure, setProcedure] = useState<Procedure>("descriptive");
  const picker = useRef<HTMLDetailsElement>(null);
  const firstField = useRef<HTMLSelectElement>(null);
  const methodField = useRef<HTMLSelectElement>(null);
  const followChoice = useRef(false);
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [mean, setMean] = useState("");
  const [groupA, setGroupA] = useState("");
  const [groupB, setGroupB] = useState("");
  const [pendingMessage, setPendingMessage] = useState("");
  const [error, setError] = useState("");
  const attempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const referenceField = useRef<HTMLInputElement>(null);
  const [referenceError, setReferenceError] = useState("");
  const follow = useRef<{ trigger: HTMLElement; target: "result" | number } | null>(null);
  const runHeading = useRef<HTMLHeadingElement>(null);
  const historyList = useRef<HTMLUListElement>(null);
  const runId = run?.id;

  // A running result or the final page removes its trigger. Follow that action
  // only if focus stayed on the initiating control until the response arrived.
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
  const ready = !busy && !active && !dirty;
  const canConfigure = engines.some(value => engineOnline(history, value));
  const engineReady = engineOnline(history, engine);
  const supported = supportsMethod(engine, procedure);
  const canStart = ready && engineReady && supported;
  const savedEngine = run?.parameters.engine ?? "python";
  const historyLoading = !history && !historyError;
  const workerUnavailable = Boolean(history && !canConfigure);
  const reconnecting = active && reconnectingRun === runId;
  const failureMessage = historyError || error;
  const historyMessage = historyLoading ? "Loading analysis history…" :
    workerUnavailable ? "The analysis worker is unavailable in this environment. You can still open saved runs." : "";
  const runMessage = run ? `${procedureLabels[run.parameters.procedure]} · ${engineNames[savedEngine]} · ${stateLabels[run.status]}.` : "";
  const reconnectingMessage = reconnecting ? "The latest run status is unavailable. PenPal will check again automatically." : "";
  const statusMessage = failureMessage ? "" : pendingMessage || reconnectingMessage || historyMessage || runMessage;
  const statusClass = !statusMessage ? "sr-only" : pendingMessage ? "notice" :
    reconnecting || workerUnavailable ? "notice warning" : historyLoading ? undefined : "sr-only";

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<History>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]) })
      .then((result) => {
        if (controller.signal.aborted) return;
        setHistory(result);
        // Select a default only on initial load. Later availability changes must never switch an active choice.
        if (!result.available && result.jamoviAvailable) setEngine("jamovi");
      })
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
        if (response.run?.id !== runId || !matchesRunEngine(response.run, savedEngine)) {
          setReconnectingRun(undefined);
          setRun(undefined);
          setError("The response did not match the requested run and engine. Reopen it from Analysis history.");
          return;
        }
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
  }, [active, path, runId, savedEngine]);

  const { firstColumns, secondColumns, paired, missing } = analysisColumns(view.settings, procedure, first);
  const grouped = procedure === "welch";
  const firstSetting = view.settings[Number(first) - 1];
  const secondSetting = view.settings[Number(second) - 1];
  const unitProblem = procedure === "paired-t" ? pairedUnitProblem(firstSetting, secondSetting) : null;
  const booleanGroup = secondColumns.find(({ id }) => id === Number(second))?.type === "boolean";
  const targetField = missing ? methodField : firstField;

  useLayoutEffect(() => {
    if (!followChoice.current) return;
    followChoice.current = false;
    targetField.current?.focus();
  }, [procedure, targetField]);

  function chooseMethod(next: Procedure, fromPicker = false) {
    if (!supportsMethod(engine, next)) return;
    if (fromPicker) {
      if (picker.current) picker.current.open = false;
      if (next === procedure) targetField.current?.focus();
      else followChoice.current = true;
    }
    if (next === procedure) return;
    setProcedure(next);
    setFirst("");
    setSecond("");
    setGroupA("");
    setGroupB("");
    setMean("");
    setError("");
  }

  async function perform(progress: string, task: () => Promise<void>) {
    setPendingMessage(progress);
    setReferenceError("");
    setError("");
    try { await task(); }
    catch (fault) { setError(message(fault)); }
    finally { setPendingMessage(""); }
  }

  async function readRun(id: string, trigger?: HTMLElement, reference?: AnalysisReference, expectedEngine?: AnalysisEngine) {
    const result = await requestJson<{ run: AnalysisRun }>(`${path}?run=${id}`, { signal: AbortSignal.timeout(12_000) });
    const saved = result.run;
    if (saved?.id !== id || (saved.manifest && (saved.manifest.dataset.id !== view.dataset.id ||
        saved.manifest.dataset.revision !== saved.dataset_revision))) {
      throw new Error("The response did not match the requested run and dataset. Try again.");
    }
    if (!matchesRunEngine(saved, expectedEngine)) throw new Error("The saved run and analysis engine do not match.");
    if (reference && reference.kind !== "id") {
      const preview = prepareResults(saved, view.dataset.id);
      if (!preview || !matchesAnalysisReference(reference, preview)) {
        throw new Error("The reference differs from the saved result. Paste only the run ID to inspect the original.");
      }
    }
    if (trigger && document.activeElement === trigger) follow.current = { trigger, target: "result" };
    setReconnectingRun(undefined);
    setRun(result.run);
    return result.run;
  }

  function findSavedRun(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || active) return;
    const reference = parseAnalysisReference(referenceField.current?.value ?? "");
    if (!reference) {
      setReferenceError("Paste one complete run ID, analysis reference or statistics table caption.");
      return;
    }
    const control = document.activeElement;
    const trigger = control instanceof HTMLElement && event.currentTarget.contains(control) ? control : undefined;
    void perform("Finding saved run…", async () => {
      try {
        await readRun(reference.id, trigger, reference);
      } catch (fault) {
        const reason = fault instanceof ProjectRequestError && fault.status === 404
          ? "Run not found in this dataset. Check the run ID and the open dataset." : message(fault);
        setReferenceError(reason + (run ? " The previous run is still open." : ""));
      }
    });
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
    const selectedEngine = parameters.engine ?? "python";
    if (!ready || !engineOnline(history, selectedEngine) || !supportsMethod(selectedEngine, parameters.procedure)) return;
    const key = JSON.stringify([revision, parameters]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const id = attempt.current.id;
    void perform("Starting analysis…", async () => {
      await requestJson<{ id: string }>(path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, revision, parameters }), signal: AbortSignal.timeout(20_000) });
      const saved = await readRun(id, trigger, undefined, selectedEngine);
      setHistory((current) => current && { ...current, runs: [saved, ...current.runs.filter((row) => row.id !== id)] });
      attempt.current = undefined;
    });
  }

  function submit() {
    if (!canStart || !first || (paired && !second) || unitProblem) return;
    if (grouped && (!groupA || !groupB) || procedure === "one-sample-t" && !mean.trim()) {
      setError(grouped ? "Enter the two group values from the dataset." : "Enter a comparison mean.");
      return;
    }
    const parsed = analysisParameters.safeParse({ ...(engine === "jamovi" ? { engine } : {}),
      procedure, variables: paired ? [Number(first), Number(second)] : [Number(first)],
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
    {canConfigure && <div className="workspace-filters">
      <label className="field">Analysis engine
        <select disabled={busy} value={engine} aria-describedby="analysis-engine-help" onChange={event => {
          const next = engines.find(value => value === event.target.value);
          if (!next || !engineOnline(history, next)) return;
          setEngine(next);
          setError("");
        }}>
          {engines.map(value => <option key={value} value={value} disabled={!engineOnline(history, value)}>
            {engineNames[value]}{!engineOnline(history, value) && " (unavailable)"}
          </option>)}
        </select>
      </label>
      <p id="analysis-engine-help" className="profile-field-note">
        {engine === "jamovi" ? "jamovi uses R and jmv for descriptives, t-tests and one-way Welch ANOVA."
          : "Python uses NumPy and SciPy for all listed methods except one-way Welch ANOVA."}{" "}
        {!engineOnline(history, "jamovi") && "The jamovi worker is unavailable."}
        {!engineOnline(history, "python") && "The Python worker is unavailable."}
      </p>
    </div>}
    <details ref={picker} className="export-details">
      <summary>Choose by research question</summary>
      <div className="guide-excerpt">
        <p className="profile-field-note">{canConfigure
          ? "Choose a goal to set up the method. You’ll select the variables and decide when to run it."
          : "Browse the methods here. Starting a run requires an available analysis worker."}</p>
        <div className="workspace-filters analysis-export-actions">
          {procedures.map(value => {
            const guide = analysisGuide[value];
            const otherEngine = engine === "jamovi" ? "Python" : "jamovi";
            const compatible = supportsMethod(engine, value);
            return canConfigure
              ? <button key={value} type="button" className="button secondary" disabled={busy || !compatible || !engineReady}
                  aria-labelledby={"goal-" + value} aria-describedby={"method-" + value} onClick={() => chooseMethod(value, true)}>
                  <span><span id={"goal-" + value}>{guide.goal}</span><br />
                    <span className="profile-field-note" id={"method-" + value}>{procedureLabels[value]}
                      {!compatible && ` · ${otherEngine} only`}</span></span>
                </button>
              : <div key={value}><strong>{guide.goal}</strong>
                  <p className="profile-field-note">{procedureLabels[value]} · {guide.setup}</p></div>;
          })}
        </div>
      </div>
    </details>
    {canConfigure && <>
      <div id="analysis-method-help" className="profile-field-note">
        {!supported || !engineReady
          ? <p className="notice warning" role="status">{procedureLabels[procedure]} is unavailable with the selected engine. Choose another method or engine.</p>
          : <><strong>{procedureLabels[procedure]}</strong> · {analysisGuide[procedure].setup}</>}
        {supported && engineReady && missing && <p className="notice warning">The saved columns don’t fit this method. Review the included columns and types in the Data dictionary.
          {analysisGuide[procedure].inputs.includes("category") && " If numbers represent group labels, set that column to Text."}</p>}
      </div>
      <div className="methods-mapping">
        <label className="field">Analysis method<select ref={methodField} aria-describedby="analysis-method-help"
          value={procedure} disabled={busy} onChange={(event) => {
            const selected = procedures.find((value) => value === event.target.value);
            if (selected) chooseMethod(selected);
          }}>{procedures.map(value => <option value={value} key={value} disabled={!supportsMethod(engine, value)}>
            {procedureLabels[value]}{!supportsMethod(engine, value) && (engine === "jamovi" ? " (Python only)" : " (jamovi only)")}
          </option>)}</select></label>
        <label className="field">{procedure === "linear-regression" ? "Predictor column" : paired ? "First column" : "Analysis column"}
          <select ref={firstField} aria-describedby="analysis-method-help" value={first} disabled={busy || !supported || !engineReady} onChange={(event) => {
            setFirst(event.target.value);
            setMean("");
            if (second === event.target.value) setSecond("");
          }}><option value="">Choose a column</option>{firstColumns.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
        </label>
        {paired && <label className="field">{grouped || procedure === "anova" ? "Grouping column" : procedure === "linear-regression" ? "Outcome column" : "Second column"}
          <select value={second} disabled={busy || !supported || !engineReady} onChange={(event) => { setSecond(event.target.value); setGroupA(""); setGroupB(""); }}>
            <option value="">Choose a column</option>{secondColumns.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            {(grouped || procedure === "anova") && firstColumns.filter(({ id }) => String(id) !== first)
              .map(({ id, name }) => <option key={id} disabled>{name} (Number, set to Text to group by it)</option>)}</select>
        </label>}
        {procedure === "one-sample-t" && <label className="field">Comparison mean{firstSetting?.unit && " (" + firstSetting.unit + ")"}
          <input type="number" step="any" value={mean} disabled={busy} onChange={(event) => setMean(event.target.value)} />
        </label>}
        {grouped && [{ label: "First group", value: groupA, setValue: setGroupA }, { label: "Second group", value: groupB, setValue: setGroupB }]
          .map(({ label, value, setValue }) => <label className="field" key={label}>{label}{booleanGroup
            ? <select disabled={busy} value={value} onChange={(event) => setValue(event.target.value)}><option value="">Choose a value</option>
              <option value="true">True</option><option value="false">False</option></select>
            : <input maxLength={4000} disabled={busy} value={value} onChange={(event) => setValue(event.target.value)} />}</label>)}
      </div>
      {grouped && <p className="profile-field-note">Use the exact values from the grouping column. The test reports the first group mean minus the second.</p>}
      {unitProblem && <p role="alert" className="notice warning">{unitProblem}</p>}
      <div><button className="button primary" type="button" disabled={!first || (paired && !second) || !!unitProblem || dirty || !supported || !engineReady}
        aria-disabled={!canStart || undefined} onClick={submit}>Run analysis</button></div>
    </>}
    <form className="form-stack" aria-label="Find a saved analysis" onSubmit={findSavedRun}>
      <label className="field">Run ID or manuscript reference
        <input ref={referenceField} readOnly={busy || active} autoComplete="off" spellCheck={false}
          aria-describedby="analysis-lookup-help analysis-lookup-error" aria-invalid={Boolean(referenceError)}
          onChange={() => setReferenceError("")} />
      </label>
      <p id="analysis-lookup-help" className="profile-field-note">Paste a run ID, the “Analysis run” line or a statistics table caption to open a saved run from this dataset.</p>
      <p id="analysis-lookup-error" className={referenceError ? "notice warning" : "sr-only"} role="alert">{referenceError}</p>
      <div className="project-action-buttons analysis-export-actions">
        <button className="button secondary" type="submit" aria-disabled={busy || active || undefined}>Find saved run</button>
      </div>
    </form>
    {run && <RunDetails run={run} view={view} path={path} headingRef={runHeading}
      writingPath={writingProject && !dirty && !busy ? projectPath(writingProject, "write") + "&dataset=" + view.dataset.id + "&run=" + run.id : undefined}
      offline={!engineOnline(history, savedEngine)} disabled={!ready} onRerun={(trigger) => start(run.parameters, run.dataset_revision, trigger)} />}
    {history && history.runs.length > 0 && <section className="form-stack" aria-label="Analysis history">
      <h3>Analysis history</h3>
      <ul ref={historyList} className="project-result-list">{history.runs.map((entry, index) => <li key={entry.id} className="guide-source">
        <div><strong>{procedureLabels[entry.parameters.procedure]}</strong><p>{engineNames[entry.parameters.engine ?? "python"]} · {stateLabels[entry.status]} · {revisionLabel(entry.dataset_revision)} · {timestamp(entry.created_at)}</p></div>
        <button className="button secondary" type="button" aria-disabled={busy || entry.id === runId || undefined}
          aria-label={`Open run ${index + 1} · ${procedureLabels[entry.parameters.procedure]} · ${revisionLabel(entry.dataset_revision)} · ${timestamp(entry.created_at)} · ${engineNames[entry.parameters.engine ?? "python"]}`}
          onClick={(event) => {
            if (busy || entry.id === runId) return;
            const trigger = event.currentTarget;
            void perform("Opening saved analysis…", async () => { await readRun(entry.id, trigger, undefined, entry.parameters.engine ?? "python"); });
          }}>Open run</button>
      </li>)}</ul>
      {history.next !== null && <div><button type="button" className="button secondary" aria-disabled={busy || undefined}
        onClick={(event) => loadEarlierRuns(event.currentTarget)}>Earlier runs</button></div>}
    </section>}
  </section>;
}
