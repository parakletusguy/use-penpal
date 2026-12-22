"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { downloadSheet } from "@/lib/spreadsheet-csv";
import { History, Save } from "lucide-react";
import { EthicsFields, EthicsSnapshot } from "@/components/methods-ethics";
import { EttaAvatar, Modal, useRevisionFocus } from "@/components/primitives";
import { InstrumentFields, MethodsPlanningSnapshot, SamplingFields, type InstrumentSource } from "@/components/methods-planning";
import { QualitativeFields, QualitativeSnapshot } from "@/components/methods-qualitative";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { designOptions, mappingIssues, methodsInput, planIssues, studyDesigns, updateObjectives,
  type MethodsPlan, type MethodsRevision, type MethodsWorkspace, type ObjectiveMapping } from "@/lib/methods-plan";
import type { QualitativePreviews } from "@/lib/methods-qualitative";
import { projectPath } from "@/lib/workflow";

const date = (time: string) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const profileVersionText = (version: number) => version ? "Research profile revision " + version : "Starting research profile";
const selections = [
  { key: "question", label: "Research question", choices: "questions" },
  { key: "hypothesis", label: "Hypothesis (if applicable)", choices: "hypotheses" },
  { key: "variable", label: "Variable", choices: "variables" },
] as const;
const responses = [
  { key: "method", label: "Method" },
  { key: "evidence", label: "Evidence to collect or use" },
  { key: "analysis", label: "Analysis" },
  { key: "operationalDefinition", label: "Operational definition (if applicable)" },
] as const;
type RevisionDetail = { revision: MethodsRevision; quotePreviews: QualitativePreviews };

function MethodsHistory({ path, projectId, onClose }: { path: string; projectId: string; onClose: () => void }) {
  const [rows, setRows] = useState<Omit<MethodsRevision, "plan">[]>();
  const [detail, setDetail] = useState<RevisionDetail>();
  const details = detail?.revision;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { heading, revisionButton } = useRevisionFocus(details?.version, busy);
  useEffect(() => {
    const controller = new AbortController();
    void requestJson<{ revisions: Omit<MethodsRevision, "plan">[] }>(path + "?history=1",
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) })
      .then((result) => { if (!controller.signal.aborted) setRows(result.revisions); })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Plan history could not be opened.");
      });
    return () => controller.abort();
  }, [path]);

  async function view(version: number) {
    setBusy(true);
    setError("");
    try {
      setDetail(await requestJson<RevisionDetail>(path + "?version=" + version, { signal: AbortSignal.timeout(15_000) }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "This revision could not be opened.");
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="Methods plan history" onClose={onClose} dismissible={!busy}>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {!rows && !error && <p role="status">Loading plan history…</p>}
    {rows?.length === 0 && <p>No methods plan has been saved.</p>}
    {!details && rows && <ul className="project-result-list" aria-label="Latest methods revisions">
      {rows.map((row) => <li className="panel detail-panel" key={row.version}>
        <h3>Revision {row.version}</h3>
        <p>{row.confirmed_at ? "Confirmed by you · " + date(row.confirmed_at) : "Draft · " + date(row.created_at)}</p>
        <p>{profileVersionText(row.profile_version)}</p>
        <button {...revisionButton(row.version)} className="button secondary" type="button" disabled={busy} onClick={() => void view(row.version)}>View revision {row.version}</button>
      </li>)}
    </ul>}
    {details && <div className="form-stack">
      <h3 ref={heading} tabIndex={-1}>Revision {details.version} · {details.plan.design ? designOptions[details.plan.design].title : "Design unselected"}</h3>
      <button className="text-button inline-link" type="button" onClick={() => setDetail(undefined)}>Back to revisions</button>
      <p>{details.plan.rationale}</p>
      {details.plan.rows.map((row) => <article className="panel detail-panel" key={row.objective}>
        <h3>{row.objective}</h3>
        <dl className="profile-snapshot">
          {[...selections, ...responses].map(({ key, label }) => row[key] && <div key={key}><dt>{label}</dt><dd>{row[key]}</dd></div>)}
        </dl>
      </article>)}
      <MethodsPlanningSnapshot sampling={details.plan.sampling} instruments={details.plan.instruments} projectId={projectId} />
      {details.plan.ethics && <EthicsSnapshot projectId={projectId} ethics={details.plan.ethics} />}
      {details.plan.qualitative && <QualitativeSnapshot projectId={projectId} plan={details.plan.qualitative} previews={detail?.quotePreviews ?? {}} />}
    </div>}
  </Modal>;
}

export function MethodsPlanEditor({ projectId, initial, initialQuotes, sources }: {
  projectId: string; initial: MethodsWorkspace; initialQuotes: QualitativePreviews; sources: InstrumentSource[];
}) {
  const { profile, profileVersion } = initial;
  const prefix = useId();
  const path = "/api/projects/" + projectId + "/methods";
  const [revision, setRevision] = useState(initial.revision);
  const [plan, setPlan] = useState(() => initial.revision?.plan ?? updateObjectives({ design: null, rationale: "", rows: [] }, profile.objectives));
  const [quotePreviews, setQuotePreviews] = useState(initialQuotes);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState(false);
  const [history, setHistory] = useState(false);
  const latestAttempt = useRef<{ key: string; id: string } | null>(null);
  const changedProfile = revision !== null && revision.profile_version !== profileVersion;
  const changedPlan = !revision || JSON.stringify(plan) !== JSON.stringify(revision.plan);
  const issues = planIssues(plan, profile);
  function downloadAlignment() {
    const saved = revision && !changedPlan && !changedProfile;
    const state = !saved ? "Working draft" : revision.confirmed_at ? "Confirmed by researcher" : "Saved draft";
    downloadSheet("penpal-methods-alignment.csv", [
      ["Status", "Plan revision", "Research profile", "Confirmed at", "Design", "Objective",
        ...selections.map(item => item.label), ...responses.map(item => item.label), "Mapping checks"],
      ...plan.rows.map(row => [state, saved ? revision.version : "", profileVersionText(profileVersion),
        saved ? revision.confirmed_at ?? "" : "", plan.design ? designOptions[plan.design].title : "Design unselected",
        row.objective, ...selections.map(({ key }) => row[key]), ...responses.map(({ key }) => row[key] ?? ""),
        mappingIssues(row, plan.design, profile).join(" ")]),
    ]);
  }
  const design = plan.design ? designOptions[plan.design] : null;

  function edit(value: MethodsPlan) {
    setPlan(value);
    setReviewed(false);
    setNotice("");
  }

  function updateRow(objective: string, key: Exclude<keyof ObjectiveMapping, "objective">, value: string) {
    edit({ ...plan, rows: plan.rows.map((row) => row.objective === objective ? { ...row, [key]: value } : row) });
  }

  async function save(confirm: boolean) {
    if (busy || conflict || (confirm && (!reviewed || issues.length))) return;
    const update = { version: revision?.version ?? 0, profileVersion, confirm, plan };
    const key = JSON.stringify(update);
    if (latestAttempt.current?.key !== key) latestAttempt.current = { key, id: crypto.randomUUID() };
    const input = methodsInput.safeParse({ ...update, operationId: latestAttempt.current.id });
    if (!input.success) { setError("Check the length and format of the methods fields."); return; }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await requestJson<RevisionDetail>(path, { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(input.data), signal: AbortSignal.timeout(18_000) });
      setRevision(result.revision);
      setPlan(result.revision.plan);
      setQuotePreviews(result.quotePreviews);
      setReviewed(false);
      latestAttempt.current = null;
      setNotice(confirm ? "Methods plan confirmed." : "Methods plan draft saved.");
    } catch (failure) {
      if (failure instanceof ProjectRequestError && failure.status === 409) setConflict(true);
      setError(failure instanceof Error ? failure.message : "The methods plan could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <header className="page-heading heading-actions">
      <div><h1>Methods plan</h1><p>{profileVersionText(profileVersion)}</p></div>
      <div className="project-action-buttons">
        <Link className="button secondary" href={projectPath(projectId, "profile")}>Research profile</Link>
        <button className="button secondary" type="button" onClick={() => setHistory(true)}>
          <History size={17} aria-hidden="true" />Plan history
        </button>
      </div>
    </header>
    {changedProfile ? <p className="notice warning">The research profile changed after this plan was saved. Review the mappings and confirm a new revision.</p>
      : revision?.confirmed_at && !changedPlan ? <p className="notice">Revision {revision.version} confirmed by you on {date(revision.confirmed_at)}.</p>
      : revision && <p className="profile-field-note">Saved revision {revision.version}</p>}
    {error && <p className="notice warning" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {conflict && <button className="button secondary" type="button" onClick={() => window.location.reload()}>Discard local changes and reload</button>}
    <form className="form-stack methods-plan" onSubmit={(event) => { event.preventDefault(); void save(true); }}>
      <section className="panel detail-panel form-stack" aria-label="Research design">
        <h2>Research design</h2>
        <div className="field">
          <label htmlFor={prefix + "-design"}>Design</label>
          <select id={prefix + "-design"} value={plan.design ?? ""} disabled={busy} onChange={(event) => {
            edit({ ...plan, design: studyDesigns.find((item) => item === event.target.value) ?? null });
          }}>
            <option value="">Choose a design</option>
            {studyDesigns.map((item) => <option key={item} value={item}>{designOptions[item].title}</option>)}
          </select>
        </div>
        {design && <p>{design.fit} {design.tradeoff}</p>}
        <details className="export-details">
          <summary>Compare designs</summary>
          <dl className="profile-snapshot">{studyDesigns.map((item) => <div key={item}>
            <dt>{designOptions[item].title}</dt><dd>{designOptions[item].fit} {designOptions[item].tradeoff}</dd>
          </div>)}</dl>
        </details>
        <div className="field">
          <label htmlFor={prefix + "-rationale"}>Why this design fits</label>
          <textarea id={prefix + "-rationale"} rows={3} value={plan.rationale} maxLength={1500} disabled={busy}
            onChange={(event) => edit({ ...plan, rationale: event.target.value })} />
        </div>
      </section>
      <section className="form-stack" aria-label="Objective alignment">
        <header className="heading-actions"><h2>Objective alignment</h2>
          {JSON.stringify(plan.rows.map(({ objective }) => objective)) !== JSON.stringify([...new Set(profile.objectives)]) &&
            <button className="button secondary" type="button" disabled={busy}
              onClick={() => edit(updateObjectives(plan, profile.objectives))}>Match current objectives</button>}
        </header>
        {plan.rows.length > 0 && <div className="heading-actions">
          <p className="profile-field-note">{plan.rows.filter(row => !mappingIssues(row, plan.design, profile).length).length} of {plan.rows.length} objectives mapped without warnings.
            {(changedPlan || changedProfile) && " The spreadsheet includes current edits as a working draft."}</p>
          <button className="button secondary" type="button" onClick={downloadAlignment}>Download alignment CSV</button>
        </div>}
        {!plan.rows.length && <p>{profile.objectives.length
          ? "Choose Match current objectives to bring your saved objectives into this plan."
          : "Add objectives in the research profile to start the alignment matrix."}</p>}
        {plan.rows.map((row, index) => {
          const rowIssues = mappingIssues(row, plan.design, profile);
          const id = prefix + "-" + index;
          return <fieldset className="panel profile-fields" key={row.objective}>
            <legend>{row.objective}</legend>
            <div className="methods-mapping">
              {selections.map(({ key, label, choices }) => <div className="field" key={key}>
                <label htmlFor={id + "-" + key}>{label}</label>
                <select id={id + "-" + key} value={row[key]} disabled={busy}
                  onChange={(event) => updateRow(row.objective, key, event.target.value)}>
                  <option value="">Choose from the research profile</option>
                  {row[key] && !profile[choices].includes(row[key]) && <option value={row[key]}>{row[key]} (previous)</option>}
                  {[...new Set(profile[choices])].map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                </select>
              </div>)}
              {responses.map(({ key, label }) => <div className="field" key={key}>
                <label htmlFor={id + "-" + key}>{label}</label>
                <textarea id={id + "-" + key} rows={2} value={row[key] ?? ""} disabled={busy} maxLength={key === "operationalDefinition" ? 600 : 500}
                  onChange={(event) => updateRow(row.objective, key, event.target.value)} />
              </div>)}
            </div>
            {rowIssues.length > 0 && <ul className="methods-issues">{rowIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
          </fieldset>;
        })}
      </section>
      <SamplingFields plan={plan.sampling} disabled={busy} onChange={(sampling) => edit({ ...plan, sampling })} />
      <InstrumentFields projectId={projectId} entries={plan.instruments ?? []} disabled={busy} sources={sources}
        onChange={(instruments) => edit({ ...plan, instruments })} />
      <QualitativeFields projectId={projectId} plan={plan.qualitative} previews={quotePreviews} disabled={busy}
        onChange={(qualitative) => edit({ ...plan, qualitative })}
        onQuote={(key, text) => setQuotePreviews((current) => ({ ...current, [key]: text }))} />
      <EthicsFields projectId={projectId} ethics={plan.ethics} disabled={busy} onChange={(ethics) => edit({ ...plan, ethics })} />
      <section className="panel detail-panel form-stack" aria-label="Confirm methods plan">
        <h2><EttaAvatar /> Review the plan</h2>
        {issues.length > 0 && <ul className="methods-issues">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
        <label className="check-row"><input type="checkbox" checked={reviewed} disabled={busy || issues.length > 0}
          onChange={(event) => setReviewed(event.target.checked)} /><span>I reviewed the design and every objective mapping.</span></label>
        <div className="project-action-buttons">
          <button className="button secondary" type="button" disabled={busy || conflict || (!changedPlan && !changedProfile)}
            onClick={() => void save(false)}><Save size={17} aria-hidden="true" />Save draft</button>
          <button className="button primary" type="submit" disabled={busy || conflict || !reviewed || issues.length > 0}>Confirm methods plan</button>
        </div>
      </section>
    </form>
    {history && <MethodsHistory path={path} projectId={projectId} onClose={() => setHistory(false)} />}
  </section>;
}
