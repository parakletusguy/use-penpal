"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BadgeCheck, History, Save } from "lucide-react";
import { CitedRuleFields, CitedRuleSnapshot, GuideLibrary } from "@/components/guidance-sources";
import { Modal, useRevisionFocus } from "@/components/primitives";
import { ProjectDetailsFields } from "@/components/project-details-fields";
import { emptyDetails, type ProjectDetails } from "@/lib/project-details";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import type { GuideSource } from "@/lib/manuscript-import";
import { chaptersToReview, dataStages, pendingProfileReviews, profileLabels, researchProfileSchema, reviewLabels, stageLabels,
  type CitedRule, type ProfileField, type ProfileReview, type ProfileRevision, type ProfileRevisionSummary, type ResearchProfile } from "@/lib/research-profile";
import { projectPath, type DraftSection } from "@/lib/workflow";

type ProfileSnapshot = { revision: ProfileRevision; guides: GuideSource[] };
type ProfileResponse = ProfileSnapshot & { reviews: ProfileReview[] };
type HistoryPage = { revisions: ProfileRevisionSummary[]; next: number | null };
type EditableField = Exclude<ProfileField, "citedRules">;
type EditableFields = Record<EditableField, string>;
type TextField = Exclude<EditableField, "dataStage" | keyof ProjectDetails>;
const messageFor = (error: unknown) => error instanceof Error ? error.message : "That action could not be completed.";
const revisionLabel = (version: number) => version === 0 ? "Starting profile" : "Revision " + version;
const time = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const textFields = {
  topic: { limit: 160, list: false }, problem: { limit: 2400, list: false },
  questions: { limit: 4815, list: true }, objectives: { limit: 4815, list: true },
  hypotheses: { limit: 4815, list: true }, methods: { limit: 3000, list: false },
  population: { limit: 1500, list: false }, variables: { limit: 4815, list: true },
  terms: { limit: 4815, list: true }, documentRules: { limit: 3000, list: false },
} satisfies Record<TextField, { limit: number; list: boolean }>;

function editable({ citedRules = [], ...profile }: ResearchProfile): { fields: EditableFields; rules: CitedRule[] } {
  return {
    fields: {
      ...emptyDetails, ...profile, questions: profile.questions.join("\n"), objectives: profile.objectives.join("\n"),
      hypotheses: profile.hypotheses.join("\n"), variables: profile.variables.join("\n"), terms: profile.terms.join("\n"),
    },
    rules: citedRules,
  };
}

function parseFields(fields: EditableFields, rules: CitedRule[]) {
  const entries = (value: string) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return researchProfileSchema.safeParse({
    ...fields, questions: entries(fields.questions), objectives: entries(fields.objectives),
    hypotheses: entries(fields.hypotheses), variables: entries(fields.variables), terms: entries(fields.terms), citedRules: rules,
  });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <fieldset className="panel profile-fields"><legend>{title}</legend>{children}</fieldset>;
}

function ProfileHistory({ path, projectId, outline, onClose }: {
  path: string; projectId: string; outline: DraftSection["attrs"][]; onClose: () => void;
}) {
  const [page, setPage] = useState<HistoryPage>();
  const [snapshot, setSnapshot] = useState<ProfileSnapshot>();
  const [busy, setBusy] = useState(false);
  const { heading, revisionButton } = useRevisionFocus(snapshot?.revision.version, busy);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<HistoryPage>(path + "?history=1", { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setPage(result); })
      .catch((failure: unknown) => { if (!controller.signal.aborted) setError(messageFor(failure)); });
    return () => controller.abort();
  }, [path]);

  async function load(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await task(); }
    catch (failure) { setError(messageFor(failure)); }
    finally { setBusy(false); }
  }

  return <Modal title="Profile history" onClose={onClose} dismissible={!busy}>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {!page && !error && <p role="status">Loading saved profile revisions…</p>}
    {page?.revisions.length === 0 && <p>Profile history starts when you save your first change.</p>}
    {!snapshot && page && <ul className="profile-history">
      {page.revisions.map((row) => <li className="panel detail-panel" key={row.version}>
        <h3>{revisionLabel(row.version)}</h3>
        <time dateTime={row.created_at}>{time(row.created_at)}</time>
        {row.changed_fields.length > 0 && <p>{row.changed_fields.map((field) => profileLabels[field]).join(", ")}</p>}
        <button {...revisionButton(row.version)} className="button secondary" type="button" disabled={busy} onClick={() => void load(async () => {
          const result = await requestJson<ProfileSnapshot>(path + "?version=" + row.version,
            { signal: AbortSignal.timeout(20_000) });
          setSnapshot(result);
        })}>View {revisionLabel(row.version).toLowerCase()}</button>
      </li>)}
    </ul>}
    {!snapshot && page && page.next !== null && <button className="button secondary" type="button" disabled={busy}
      onClick={() => void load(async () => {
        const result = await requestJson<HistoryPage>(path + "?history=1&before=" + page.next,
          { signal: AbortSignal.timeout(20_000) });
        setPage({ revisions: [...page.revisions, ...result.revisions], next: result.next });
      })}>Earlier revisions</button>}
    {snapshot && <>
      <h3 ref={heading} tabIndex={-1}>{revisionLabel(snapshot.revision.version)}</h3>
      <button className="text-button inline-link" type="button" onClick={() => setSnapshot(undefined)}>All profile revisions</button>
      <dl className="profile-snapshot">{(Object.keys(profileLabels) as ProfileField[]).map((field) => {
        const profile = snapshot.revision.profile;
        if (field === "citedRules") return profile.citedRules?.length ? <div key={field}>
          <dt>{profileLabels[field]}</dt><dd><CitedRuleSnapshot projectId={projectId} rules={profile.citedRules}
            sources={snapshot.guides} outline={outline} /></dd>
        </div> : null;
        const value = profile[field];
        if (Array.isArray(value) ? value.length === 0 : !value) return null;
        return <div key={field}><dt>{profileLabels[field]}</dt><dd>
          {field === "dataStage" ? stageLabels[profile.dataStage] : Array.isArray(value) ? value.join("\n") : value}
        </dd></div>;
      })}</dl>
    </>}
  </Modal>;
}

export function ResearchProfileForm({ projectId, initial, initialReviews, initialGuides, outline }: {
  projectId: string; initial: ProfileRevision; initialReviews: ProfileReview[]; initialGuides: GuideSource[]; outline: DraftSection["attrs"][];
}) {
  const path = "/api/projects/" + projectId + "/profile";
  const [revision, setRevision] = useState(initial);
  const [draft, setDraft] = useState(() => editable(initial.profile));
  const { fields: values, rules } = draft;
  const [guides, setGuides] = useState(initialGuides);
  const [guideTarget, setGuideTarget] = useState<string | null>(null);
  const [reviews, setReviews] = useState(initialReviews);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [history, setHistory] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const attempt = useRef<{ key: string; operationId: string } | null>(null);
  const fieldId = useId();
  const pending = pendingProfileReviews(reviews);
  const analysisSection = ["analysis-plan", "results", "methods", "synthesis"]
    .map((id) => outline.find((section) => section.id === id)).find((section) => section !== undefined);
  const dirty = JSON.stringify(draft) !== JSON.stringify(editable(revision.profile));

  function applyResponse(result: ProfileResponse) {
    setRevision(result.revision);
    setDraft(editable(result.revision.profile));
    setGuides(result.guides);
    setReviews(result.reviews);
    setConflict(false);
    attempt.current = null;
  }

  async function perform(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setStatus("");
    setError("");
    try { await task(); }
    catch (failure) {
      if (failure instanceof ProjectRequestError && failure.status === 409) setConflict(true);
      setError(messageFor(failure));
    } finally { setBusy(false); }
  }

  function save() {
    const parsed = parseFields(values, rules);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0] as ProfileField | undefined;
      setError(field === "citedRules" ? "Enter the requirement and page or section for each cited rule."
        : field ? "Review the " + profileLabels[field].toLowerCase() + " field. Lists allow up to 16 items of 300 characters each."
        : "Check the profile fields and try again.");
      return;
    }
    const key = JSON.stringify([revision.version, parsed.data]);
    if (attempt.current?.key !== key) attempt.current = { key, operationId: crypto.randomUUID() };
    const operationId = attempt.current.operationId;
    void perform(async () => {
      const result = await requestJson<ProfileResponse>(path, {
        method: "PATCH", signal: AbortSignal.timeout(20_000), headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", version: revision.version, operationId, profile: parsed.data }),
      });
      applyResponse(result);
      setStatus("Saved profile revision " + result.revision.version + ".");
    });
  }

  function markReviewed(review: ProfileReview) {
    void perform(async () => {
      const result = await requestJson<{ review: ProfileReview }>(path, {
        method: "PATCH", signal: AbortSignal.timeout(20_000), headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "review", area: review.area, version: review.changed_version }),
      });
      setReviews((previous) => previous.map((item) => item.area === result.review.area ? result.review : item));
      setStatus(reviewLabels[review.area] + " marked reviewed.");
    });
  }

  function change(field: EditableField, value: string) {
    setDraft((previous) => ({ ...previous, fields: { ...previous.fields, [field]: value } }));
    setStatus("");
  }

  function changeRules(next: CitedRule[]) {
    setDraft((previous) => ({ ...previous, rules: next }));
    setStatus("");
    setError("");
  }

  function selectGuide({ id, file_name, purpose }: GuideSource) {
    setGuides((previous) => [...previous.filter((source) => source.id !== id), { id, file_name, purpose }]);
    changeRules(guideTarget === "new"
      ? [...rules, { id: crypto.randomUUID(), sourceId: id, requirement: "", locator: "", chapterId: null }]
      : rules.map((rule) => rule.id === guideTarget && rule.sourceId !== id
        ? { ...rule, sourceId: id, locator: "" } : rule));
    setGuideTarget(null);
  }

  function field(name: TextField) {
    const { limit, list } = textFields[name];
    const id = fieldId + "-" + name;
    const attributes = { id, value: values[name], maxLength: limit, disabled: busy,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(name, event.target.value) };
    return <div className="field">
      <label htmlFor={id}>{profileLabels[name]}{name === "hypotheses" && " (if applicable)"}</label>
      {name === "topic" ? <input {...attributes} /> : <textarea rows={list ? 3 : 4} {...attributes} />}
    </div>;
  }

  return <section>
    <header className="page-heading heading-actions">
      <div><h1>Research profile</h1><p>{revisionLabel(revision.version)}</p></div>
      <button className="button secondary" type="button" onClick={() => setHistory(true)}>
        <History size={17} aria-hidden="true" />Profile history
      </button>
    </header>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {status && <p className="notice" role="status">{status}</p>}
    {conflict && <div className="profile-reload">
      <button className="button secondary" type="button" disabled={busy} onClick={() => void perform(async () => {
        applyResponse(await requestJson<ProfileResponse>(path, { signal: AbortSignal.timeout(20_000) }));
        setStatus("Opened the latest saved profile.");
      })}>{dirty ? "Discard local edits and load latest" : "Load latest profile"}</button>
    </div>}
    <div className="profile-layout">
      <form className="form-stack" onSubmit={(event) => { event.preventDefault(); save(); }}>
        <Section title="Study scope">
          {field("topic")}
          <details className="project-details">
            <summary>Project details (optional)</summary>
            <div className="form-stack">
              <ProjectDetailsFields fields={values} change={change} disabled={busy} />
            </div>
          </details>
          {field("problem")}
          <p className="profile-field-note">Use one line for each question, objective, or hypothesis.</p>
          {field("questions")}{field("objectives")}{field("hypotheses")}
        </Section>
        <Section title="Research design">
          {field("methods")}{field("population")}
          <p className="profile-field-note">Use one line for each variable or key term.</p>
          {field("variables")}{field("terms")}
          <div className="field">
            <label htmlFor={fieldId + "-dataStage"}>Study data stage</label>
            <select id={fieldId + "-dataStage"} value={values.dataStage} disabled={busy} onChange={(event) => change("dataStage", event.target.value)}>
              {dataStages.map((value) => <option key={value} value={value}>{stageLabels[value]}</option>)}
            </select>
          </div>
        </Section>
        <Section title="Document requirements">
          {field("documentRules")}
          <CitedRuleFields projectId={projectId} rules={rules} sources={guides} outline={outline} disabled={busy}
            onChange={changeRules} onPick={setGuideTarget} />
        </Section>
        <div><button className="button primary" type="submit" disabled={!dirty || busy || conflict}>
          <Save size={17} aria-hidden="true" />{busy ? "Please wait…" : "Save profile"}
        </button></div>
      </form>
      <aside className="profile-reviews" aria-label="Profile review flags">
        <h2>Review after profile changes</h2>
        {!pending.length && <p>No review flags are open.</p>}
        {pending.map((review) => <section key={review.area} className="panel detail-panel profile-review">
          <h3>{reviewLabels[review.area]}</h3>
          <p>{review.changed_fields.map((field) => profileLabels[field]).join(", ")} changed through revision {review.changed_version}.</p>
          {review.area === "manuscript" && <details>
            <summary>Sections to check</summary>
            <ul>{chaptersToReview(outline, review.changed_fields).map((chapter) => <li key={chapter.id}>
              <Link className="inline-link" href={projectPath(projectId, "write") + "&section=" + encodeURIComponent(chapter.id)}>{chapter.title}</Link>
            </li>)}</ul>
          </details>}
          {review.area === "citations" && <Link className="inline-link" href={projectPath(projectId, "write") + "&review=citations"}>
            Open citation audit
          </Link>}
          {review.area === "analysis" && (analysisSection
            ? <Link className="inline-link" href={projectPath(projectId, "write") + "&section=" + analysisSection.id}>
              Open {analysisSection.title}
            </Link>
            : <p>Review the profile’s methods and variables before planning an analysis.</p>)}
          <button className="button secondary" type="button" disabled={busy || conflict} onClick={() => markReviewed(review)}
            aria-label={"Mark " + reviewLabels[review.area].toLowerCase() + " reviewed"}>
            <BadgeCheck size={16} aria-hidden="true" />Mark reviewed
          </button>
        </section>)}
      </aside>
    </div>
    {guideTarget && <GuideLibrary projectId={projectId} onClose={() => setGuideTarget(null)} onSelect={selectGuide} />}
    {history && <ProfileHistory path={path} projectId={projectId} outline={outline} onClose={() => setHistory(false)} />}
  </section>;
}
