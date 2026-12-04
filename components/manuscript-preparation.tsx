"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { EttaAvatar, Modal } from "@/components/primitives";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import { maxApprovedFindings, preparationLabels, preparationTasks, prepareManuscriptText,
  type PreparationInput, type PreparationTask, type PreparationResult } from "@/lib/manuscript-preparation";
import { stageLabels } from "@/lib/research-profile";
import { projectPath, sourcePath } from "@/lib/workflow";

export function ManuscriptPreparationDialog({ projectId, version, onJump, onClose }: {
  projectId: string; version: number; onJump: (paragraph: number, version: number) => void; onClose: () => void;
}) {
  const selectId = useId();
  const [task, setTask] = useState<PreparationTask>("abstract");
  const [data, setData] = useState<PreparationInput>();
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [result, setResult] = useState<PreparationResult>();
  const [clipboard, setClipboard] = useState("");
  const needsFindings = task === "abstract" || task === "conclusion";
  const showsFindings = task !== "title";

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<PreparationInput>("/api/projects/" + projectId + "/preparation?version=" + version, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then((report) => { if (!controller.signal.aborted) setData(report); })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setStale(failure instanceof ProjectRequestError && failure.status === 409);
        setError(failure instanceof Error ? failure.message : "The preparation workspace could not be opened.");
      });
    return () => controller.abort();
  }, [projectId, version, attempt]);

  function switchTask(value: string) {
    const next = preparationTasks.find((item) => item === value);
    if (!next) return;
    setTask(next);
    setSelected([]);
    setResult(undefined);
    setClipboard("");
  }

  function choose(paragraph: number, checked: boolean) {
    setSelected((saved) => checked && saved.length < maxApprovedFindings ? [...saved, paragraph] : saved.filter((item) => item !== paragraph));
    setResult(undefined);
    setClipboard("");
  }

  async function copy() {
    if (!result?.items.length) return;
    try {
      await navigator.clipboard.writeText(result.items.map(({ label, text }) => task === "title" ? text : label + "\n" + text).join("\n\n"));
      setClipboard("Copied the review copy.");
    } catch {
      setClipboard("Select the review copy text to copy it manually.");
    }
  }

  return <Modal title={<><EttaAvatar size={32} />Prepare manuscript</>} onClose={onClose}>
    {!data && !error && <p role="status">Opening the saved manuscript…</p>}
    {error && <div className="notice warning" role="alert"><p>{error}</p>
      {!stale && <button className="text-button inline-link" type="button" onClick={() => {
        setError("");
        setAttempt((count) => count + 1);
      }}>Try again</button>}
    </div>}
    {data && <div className="form-stack">
      <p className="profile-field-note">Saved draft revision {data.draftVersion + 1} · {data.profileVersion
        ? "Research profile revision " + data.profileVersion : "Starting research profile"} · {stageLabels[data.profile.dataStage]}</p>
      <form className="form-stack" onSubmit={(event) => {
        event.preventDefault();
        const prepared = prepareManuscriptText(data, task, task === "title" ? [] : selected);
        if (prepared) setResult(prepared);
        setClipboard("");
      }}>
        <div className="field">
          <label htmlFor={selectId}>Prepare</label>
          <select id={selectId} value={task} onChange={(event) => switchTask(event.target.value)}>
            {preparationTasks.map((item) => <option key={item} value={item}>{preparationLabels[item]}</option>)}
          </select>
        </div>
        {showsFindings && (data.findings.length > 0
          ? <fieldset className="panel profile-fields">
            <legend>{needsFindings ? "Approve findings to use" : "Approve findings for practice (optional)"}</legend>
            <p>Choose up to {maxApprovedFindings} findings you have checked against the study evidence.</p>
            {data.moreFindings && <p>Showing the first 40 eligible paragraphs in manuscript order.</p>}
            <ul className="project-result-list preparation-findings">
              {data.findings.map((finding) => <li key={finding.paragraph}>
                <label className="check-row">
                  <input type="checkbox" checked={selected.includes(finding.paragraph)}
                    disabled={!selected.includes(finding.paragraph) && selected.length === maxApprovedFindings}
                    onChange={(event) => choose(finding.paragraph, event.target.checked)} />
                  <span className="preparation-text">{finding.text}</span>
                </label>
                <button className="text-button inline-link" type="button" onClick={() => onJump(finding.paragraph, data.draftVersion)}>
                  Open {finding.section} · paragraph {finding.paragraph}
                </button>
              </li>)}
            </ul>
          </fieldset>
          : data.canUseFindings ? <p>Save a paragraph in Results or Findings to prepare an abstract or conclusion.</p>
            : <p>Record the study’s data stage as Collected or Analysed in the <Link className="inline-link"
              href={projectPath(projectId, "profile")}>research profile</Link> before using findings.</p>)}
        {showsFindings && data.skippedFindings > 0 && <p>Long paragraphs and paragraphs with unresolved citations require editing before selection.</p>}
        <div><button className="button primary" type="submit" disabled={needsFindings && !selected.length}>Prepare review copy</button></div>
      </form>
      {result && <section className="form-stack" aria-label="Review copy">
        <h3>{preparationLabels[task]} review copy</h3>
        <p role="status">Review copy prepared from the saved research profile and approved text.</p>
        {result.missing.length > 0 && <p className="notice warning">Add these fields to your <Link className="inline-link"
          href={projectPath(projectId, "profile")}>research profile</Link> to include them. {result.missing.join(", ")}.</p>}
        {result.items.map(({ label, text, finding }, index) => <article className="panel detail-panel form-stack" key={index}>
          <h3>{label}</h3><p className="preparation-text">{text}</p>
          {finding && <button className="text-button inline-link" type="button" onClick={() => onJump(finding.paragraph, data.draftVersion)}>
            Open {finding.section} · paragraph {finding.paragraph}
          </button>}
          {finding?.sourceIds.length ? <ul className="project-result-list">{finding.sourceIds.map((id, position) => <li key={id}>
            <Link className="inline-link" href={sourcePath(projectId, id)} target="_blank" rel="noreferrer">
              Open cited source {position + 1}<span className="sr-only"> (opens in a new tab)</span>
            </Link>
          </li>)}</ul> : null}
        </article>)}
        {result.items.length > 0 && <div><button className="button secondary" type="button" onClick={() => void copy()}>Copy review text</button></div>}
        {clipboard && <p role="status">{clipboard}</p>}
      </section>}
    </div>}
  </Modal>;
}
