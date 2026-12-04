"use client";

import Link from "next/link";
import { useId } from "react";
import { blankSamplingPlan, confidenceValues, defaultSampleInputs, estimateProportionSample, instrumentKinds,
  instrumentLabels, instrumentNotes, instrumentStatus, maxInstruments, sampleFormula, type MethodsInstrument,
  type SampleInputs, type SamplingPlan } from "@/lib/methods-planning";
import { sourcePath } from "@/lib/workflow";

export type InstrumentSource = { id: string; title: string };
const descriptions = [
  { key: "frame", label: "Sampling frame or recruitment pool" },
  { key: "approach", label: "How you will select participants or records" },
  { key: "eligibility", label: "Inclusion and exclusion criteria" },
] as const;
const numericFields = [
  { key: "margin", label: "Margin of error in percentage points", min: .1, max: 49.9, step: .1 },
  { key: "expected", label: "Expected proportion (%)", min: .1, max: 99.9, step: .1 },
  { key: "population", label: "Population size (if known)", min: 1, max: 1_000_000_000, step: 1 },
  { key: "response", label: "Expected response rate (%) (optional)", min: .1, max: 100, step: .1 },
] as const;
const sizeNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const zNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });

function SampleEstimate({ input }: { input: SampleInputs }) {
  const sample = estimateProportionSample(input);
  if (!sample) return <p role="status">Enter a valid margin of error and expected proportion to calculate the estimate.</p>;
  return <div className="form-stack">
    <p role="status"><strong>{sizeNumber.format(sample.completed)} completed responses</strong>
      {sample.invitations !== null && <> · {sizeNumber.format(sample.invitations)} invitations at the expected response rate</>}
    </p>
    <details className="export-details">
      <summary>How it’s calculated</summary>
      <ul>
        <li>Unadjusted size = z² × p(1 − p) ÷ margin² = {sizeNumber.format(sample.base)}.
          The confidence multiplier is {zNumber.format(sample.zScore)}.</li>
        {input.population !== null && <li>Finite population adjustment = unadjusted size ÷ (1 + (unadjusted size − 1) ÷ population)
          = {sizeNumber.format(sample.adjusted)}.</li>}
        <li>The completed-response target rounds up. When a response rate is entered, invitations round up after dividing the target by that rate.</li>
        <li><a className="inline-link" href={sampleFormula} target="_blank" rel="noreferrer">Sampling formula reference (opens in a new tab)</a></li>
      </ul>
    </details>
    {sample.exceedsPopulation && <p className="notice warning">
      The invitation target exceeds the population size at this response rate. Review the assumptions and the achievable precision.
    </p>}
    {sample.smallExpectedCounts && <p className="notice warning">
      One response category has fewer than 10 expected observations. Review whether a normal-approximation estimate fits this study.
    </p>}
  </div>;
}

export function SamplingFields({ plan = blankSamplingPlan, disabled, onChange }: {
  plan?: SamplingPlan; disabled: boolean; onChange: (plan: SamplingPlan) => void;
}) {
  const prefix = useId();
  return <section className="panel detail-panel form-stack" aria-label="Sampling plan">
    <h2>Sampling plan</h2>
    <div className="methods-mapping">
      {descriptions.map(({ key, label }) => <div className="field" key={key}>
        <label htmlFor={prefix + "-" + key}>{label}</label>
        <textarea id={prefix + "-" + key} rows={3} maxLength={1000} disabled={disabled} value={plan[key]}
          onChange={(event) => onChange({ ...plan, [key]: event.target.value })} />
      </div>)}
    </div>
    <label className="check-row"><input type="checkbox" checked={plan.size !== null} disabled={disabled}
      onChange={(event) => onChange({ ...plan, size: event.target.checked ? defaultSampleInputs : null })} />
      <span>Calculate sample size for one proportion</span></label>
    {plan.size && <>
      <p className="profile-field-note">For a simple random sample estimating one two-outcome proportion.
        Group comparisons, clustered surveys, and qualitative sampling use different approaches.</p>
      <div className="methods-mapping">
        <div className="field">
          <label htmlFor={prefix + "-confidence"}>Confidence level</label>
          <select id={prefix + "-confidence"} value={plan.size.confidence} disabled={disabled}
            onChange={(event) => {
              const confidence = confidenceValues.find((item) => item === event.target.value);
              if (confidence && plan.size) onChange({ ...plan, size: { ...plan.size, confidence } });
            }}>{confidenceValues.map((item) => <option key={item} value={item}>{item}%</option>)}
          </select>
        </div>
        {numericFields.map(({ key, label, ...bounds }) => <div className="field" key={key}>
          <label htmlFor={prefix + "-" + key}>{label}</label>
          <input id={prefix + "-" + key} type="number" {...bounds} disabled={disabled} value={plan.size?.[key] ?? ""}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              if (plan.size) onChange({ ...plan, size: { ...plan.size, [key]: Number.isFinite(value) ? value : null } });
            }} />
        </div>)}
      </div>
      <SampleEstimate input={plan.size} />
    </>}
  </section>;
}

export function InstrumentFields({ projectId, entries, sources, disabled, onChange }: {
  projectId: string; entries: MethodsInstrument[]; sources: InstrumentSource[];
  disabled: boolean; onChange: (items: MethodsInstrument[]) => void;
}) {
  const prefix = useId();
  function edit(id: string, update: Partial<MethodsInstrument>) {
    onChange(entries.map((candidate) => candidate.id === id ? { ...candidate, ...update } : candidate));
  }
  function reviseDraft(id: string, update: Partial<Pick<MethodsInstrument, "kind" | "items">>) {
    edit(id, { ...update, evidenceSourceId: null, evidenceNote: "" });
  }
  function addInstrument(kind: MethodsInstrument["kind"]) {
    onChange([...entries, { id: crypto.randomUUID(), title: "", kind, items: "", evidenceSourceId: null, evidenceNote: "" }]);
  }
  return <section className="form-stack" id="research-instruments" aria-label="Research instruments">
    <h2>Research instruments</h2>
    {entries.map((item, index) => {
      const id = prefix + "-" + item.id;
      return <fieldset className="panel profile-fields" key={item.id}>
        <legend>{item.title.trim() || "Instrument draft " + (index + 1)}</legend>
        <p className="profile-field-note">{instrumentStatus(item)}</p>
        <div className="methods-mapping">
          <div className="field">
            <label htmlFor={id + "-title"}>Instrument title</label>
            <input id={id + "-title"} value={item.title} disabled={disabled} maxLength={180}
              onChange={(event) => edit(item.id, { title: event.target.value })} />
          </div>
          <div className="field">
            <label htmlFor={id + "-kind"}>Instrument type</label>
            <select id={id + "-kind"} value={item.kind} disabled={disabled} onChange={(event) => {
              const kind = instrumentKinds.find((value) => value === event.target.value);
              if (kind) reviseDraft(item.id, { kind });
            }}>{instrumentKinds.map((kind) => <option key={kind} value={kind}>{instrumentLabels[kind]}</option>)}</select>
          </div>
        </div>
        <p className="profile-field-note">{instrumentNotes[item.kind]}</p>
        <div className="field">
          <label htmlFor={id + "-items"}>Draft questions or items</label>
          <textarea id={id + "-items"} disabled={disabled} value={item.items} rows={4} maxLength={3500}
            onChange={(event) => reviseDraft(item.id, { items: event.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={id + "-source"}>Validation evidence source (optional)</label>
          <select id={id + "-source"} disabled={disabled} value={item.evidenceSourceId ?? ""}
            onChange={(event) => edit(item.id, { evidenceSourceId: event.target.value || null,
              evidenceNote: item.evidenceSourceId ? "" : item.evidenceNote })}>
            <option value="">Choose a saved project source</option>
            {item.evidenceSourceId && !sources.some(({ id }) => id === item.evidenceSourceId) &&
              <option value={item.evidenceSourceId}>Previous source</option>}
            {sources.map((source) => <option value={source.id} key={source.id}>{source.title}</option>)}
          </select>
          {item.evidenceSourceId && <Link className="inline-link" href={sourcePath(projectId, item.evidenceSourceId)}
            target="_blank" rel="noreferrer">Open validation evidence (opens in a new tab)</Link>}
        </div>
        <div className="field">
          <label htmlFor={id + "-evidence"}>Validation evidence and scope</label>
          <textarea id={id + "-evidence"} disabled={disabled} value={item.evidenceNote} rows={3} maxLength={1200}
            aria-describedby={id + "-evidence-scope"}
            onChange={(event) => edit(item.id, { evidenceNote: event.target.value })} />
          <p className="profile-field-note" id={id + "-evidence-scope"}>Editing the instrument type or items clears the evidence for this draft.</p>
        </div>
        <div><button className="text-button inline-link" type="button" disabled={disabled} onClick={() =>
          onChange(entries.filter(({ id }) => id !== item.id))}>Remove instrument</button></div>
      </fieldset>;
    })}
    <div className="project-action-buttons">
      <button className="button secondary" type="button" disabled={disabled || entries.length >= maxInstruments}
        onClick={() => addInstrument("questionnaire")}>Add instrument draft</button>
      <button className="button secondary" type="button" disabled={disabled || entries.length >= maxInstruments}
        onClick={() => addInstrument("interview")}>Add interview guide</button>
    </div>
  </section>;
}

export function MethodsPlanningSnapshot({ sampling, instruments, projectId }: {
  sampling?: SamplingPlan; instruments?: MethodsInstrument[]; projectId: string;
}) {
  return <>
    {sampling && <section className="panel detail-panel form-stack">
      <h3>Sampling plan</h3>
      <dl className="profile-snapshot">
        {descriptions.map(({ key, label }) => sampling[key] && <div key={key}><dt>{label}</dt><dd>{sampling[key]}</dd></div>)}
        {sampling.size && <>
          <div><dt>Confidence level</dt><dd>{sampling.size.confidence}%</dd></div>
          {numericFields.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd>{sampling.size?.[key] ?? "Unrecorded"}</dd></div>)}
        </>}
      </dl>
      {sampling.size && <SampleEstimate input={sampling.size} />}
    </section>}
    {instruments?.map((item) => <article className="panel detail-panel form-stack" key={item.id}>
      <h3>{item.title || instrumentLabels[item.kind]}</h3><p>{instrumentLabels[item.kind]} · {instrumentStatus(item)}</p>
      <p className="preparation-text">{item.items}</p>
      {item.evidenceNote && <p className="preparation-text">{item.evidenceNote}</p>}
      {item.evidenceSourceId && <Link className="inline-link" href={sourcePath(projectId, item.evidenceSourceId)}
        target="_blank" rel="noreferrer">Open validation evidence (opens in a new tab)</Link>}
    </article>)}
  </>;
}
