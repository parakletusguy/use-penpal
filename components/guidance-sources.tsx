"use client";

import { useEffect, useId, useState } from "react";
import { Modal } from "@/components/primitives";
import { requestJson } from "@/lib/api-client";
import { guidePurposes, isGuideSource, manuscriptMaxBytes, purposeLabels, type GuidePurpose, type GuideSource,
  type ManuscriptImport, type ManuscriptImportSummary } from "@/lib/manuscript-import";
import { citedRuleLimit, type CitedRule } from "@/lib/research-profile";
import type { DraftSection } from "@/lib/workflow";

type Archive = { imports: ManuscriptImportSummary[]; next: number | null };
type Preview = { manuscript: ManuscriptImport };
const importPath = (projectId: string) => "/api/projects/" + projectId + "/imports";
const originalPath = (projectId: string, sourceId: string) => importPath(projectId) + "/" + sourceId + "?download=1";
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "The guidance file could not be opened.";
const timeout = () => AbortSignal.timeout(20_000);

export function GuideLibrary({ projectId, onClose, onSelect }: {
  projectId: string; onClose: () => void; onSelect: (source: GuideSource) => void;
}) {
  const path = importPath(projectId);
  const id = useId();
  const [archive, setArchive] = useState<Archive>();
  const [file, setFile] = useState<File>();
  const [purpose, setPurpose] = useState<GuidePurpose>("programme-guide");
  const [preview, setPreview] = useState<(ManuscriptImport & GuideSource)>();
  const [busy, setBusy] = useState<"upload" | "open">();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, timeout()]);
    void requestJson<Archive>(path + "?kind=guidance", { signal })
      .then((result) => { if (!controller.signal.aborted) setArchive(result); })
      .catch((failure: unknown) => { if (!controller.signal.aborted) setError(errorMessage(failure)); });
    return () => controller.abort();
  }, [path]);

  async function run(action: "upload" | "open", task: () => Promise<void>) {
    if (busy) return;
    setBusy(action);
    setError("");
    try { await task(); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(undefined); }
  }

  function open(source: ManuscriptImport) {
    if (!isGuideSource(source)) throw new Error("Choose a programme guide or journal instructions.");
    setPreview(source);
  }

  function upload() {
    if (!file) return;
    if (file.size > manuscriptMaxBytes) {
      setError("Choose a file up to 3 MB.");
      return;
    }
    void run("upload", async () => {
      const { manuscript } = await requestJson<Preview>(path, {
        method: "POST", body: file, signal: timeout(), headers: {
          "Content-Type": "application/octet-stream",
          "X-PenPal-File-Name": encodeURIComponent(file.name),
          "X-PenPal-File-Purpose": purpose,
        },
      });
      open(manuscript);
      setFile(undefined);
      setArchive(await requestJson<Archive>(path + "?kind=guidance", { signal: timeout() }));
    });
  }

  return <Modal title="Choose guidance" onClose={onClose} dismissible={!busy}>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {preview ? <div className="form-stack">
      <div className="guide-source">
        <div><h3>{preview.file_name}</h3><p>{purposeLabels[preview.purpose]}</p></div>
        <a className="inline-link" href={originalPath(projectId, preview.id)}>Download original</a>
      </div>
      {preview.notices.map((notice, index) => <p className="notice warning" key={index}>{notice}</p>)}
      {preview.sections.length ? <div className="guide-excerpt">
        {preview.sections.map((section, index) => <details className="guide-section" key={index}>
          <summary>{section.heading}</summary>
          {section.paragraphs.map((paragraph, position) => <p key={position}>{paragraph}</p>)}
        </details>)}
      </div> : <p>Open the original to find the rule and its page or section.</p>}
      <div className="guide-actions">
        <button className="button primary" type="button" disabled={Boolean(busy)} onClick={() => onSelect(preview)}>Use this source</button>
        <button className="button secondary" type="button" disabled={Boolean(busy)} onClick={() => setPreview(undefined)}>Back to guidance</button>
      </div>
    </div> : <>
      <form className="form-stack" onSubmit={(event) => { event.preventDefault(); upload(); }}>
        <div className="field">
          <label htmlFor={id + "-purpose"}>File type</label>
          <select id={id + "-purpose"} value={purpose} disabled={Boolean(busy)} onChange={(event) => {
            const next = guidePurposes.find((value) => value === event.target.value);
            if (next) setPurpose(next);
          }}>
            {guidePurposes.map((value) => <option value={value} key={value}>{purposeLabels[value]}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={id + "-file"}>Guidance file</label>
          <input id={id + "-file"} type="file" accept=".docx,.pdf,.txt" aria-describedby={id + "-formats"}
            disabled={Boolean(busy)} onChange={(event) => setFile(event.currentTarget.files?.[0])} />
          <p id={id + "-formats"}>DOCX, PDF, or UTF-8 text up to 3 MB.</p>
        </div>
        <div><button className="button secondary" type="submit" disabled={!file || Boolean(busy)}>
          {busy === "upload" ? "Uploading…" : "Upload and open"}
        </button></div>
      </form>
      {!archive && !error && <p role="status">Loading saved guidance…</p>}
      {archive && archive.imports.length > 0 && <section className="import-archive">
        <h3>Saved guidance</h3>
        <ul>{archive.imports.filter(isGuideSource).map((source) => <li key={source.id}>
          <div className="guide-source">
            <div><strong>{source.file_name}</strong><p>{purposeLabels[source.purpose]}</p></div>
            <button className="button secondary" type="button" disabled={Boolean(busy)}
              aria-label={"Open " + source.file_name} onClick={() => void run("open", async () => {
                const { manuscript } = await requestJson<Preview>(path + "/" + source.id, { signal: timeout() });
                open(manuscript);
              })}>Open</button>
          </div>
        </li>)}</ul>
        {archive.next !== null && <button className="button secondary" type="button" disabled={Boolean(busy)}
          onClick={() => void run("open", async () => {
            const result = await requestJson<Archive>(path + "?kind=guidance&offset=" + archive.next, { signal: timeout() });
            setArchive({ imports: [...archive.imports, ...result.imports], next: result.next });
          })}>Earlier guidance</button>}
      </section>}
    </>}
  </Modal>;
}

type RuleSources = { projectId: string; rules: CitedRule[]; sources: GuideSource[]; outline: DraftSection["attrs"][] };

export function CitedRuleFields({ projectId, rules, sources, outline, disabled, onChange, onPick }: RuleSources & {
  disabled: boolean; onChange: (rules: CitedRule[]) => void; onPick: (id: string) => void;
}) {
  const prefix = useId();
  function edit(id: string, change: Partial<CitedRule>) {
    onChange(rules.map((rule) => rule.id === id ? { ...rule, ...change } : rule));
  }
  return <div className="form-stack">
    <h2>Cited rules</h2>
    <p className="profile-field-note">Record a requirement and the page or section where it appears.</p>
    {rules.map((rule) => {
      const source = sources.find(({ id }) => id === rule.sourceId);
      const id = prefix + "-" + rule.id;
      return <fieldset className="cited-rule" key={rule.id}>
        <legend>{source?.file_name ?? "Guidance file"}</legend>
        <div className="guide-actions">
          {source && <><span>{purposeLabels[source.purpose]}</span>
            <a className="inline-link" href={originalPath(projectId, source.id)}>Download original</a></>}
          <button type="button" className="text-button inline-link" disabled={disabled}
            onClick={() => onPick(rule.id)}>Change source</button>
        </div>
        <div className="field">
          <label htmlFor={id + "-requirement"}>Requirement</label>
          <textarea id={id + "-requirement"} value={rule.requirement} maxLength={500} rows={2} disabled={disabled}
            onChange={(event) => edit(rule.id, { requirement: event.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={id + "-locator"}>Page or section</label>
          <input id={id + "-locator"} value={rule.locator} maxLength={180} disabled={disabled}
            onChange={(event) => edit(rule.id, { locator: event.target.value })} />
        </div>
        <div className="field">
          <label htmlFor={id + "-chapter"}>Applies to</label>
          <select id={id + "-chapter"} value={rule.chapterId ?? ""} disabled={disabled}
            onChange={(event) => edit(rule.id, { chapterId: event.target.value || null })}>
            <option value="">Entire manuscript</option>
            {rule.chapterId && !outline.some(({ id }) => id === rule.chapterId) &&
              <option value={rule.chapterId} disabled>Section removed from outline</option>}
            {outline.map(({ id, title }) => <option value={id} key={id}>{title}</option>)}
          </select>
        </div>
        <div><button type="button" className="text-button inline-link" disabled={disabled}
          onClick={() => onChange(rules.filter(({ id }) => id !== rule.id))}>Remove rule</button></div>
      </fieldset>;
    })}
    <div>{rules.length === citedRuleLimit ? <p>Up to {citedRuleLimit} rules can be saved.</p>
      : <button type="button" className="button secondary" disabled={disabled} onClick={() => onPick("new")}>Add cited rule</button>}</div>
  </div>;
}

export function CitedRuleSnapshot({ projectId, rules, sources, outline }: RuleSources) {
  return <ul className="cited-snapshot">{rules.map((rule) => {
    const source = sources.find(({ id }) => id === rule.sourceId);
    const target = rule.chapterId ? outline.find(({ id }) => id === rule.chapterId)?.title ?? "Section removed from outline" : "Entire manuscript";
    return <li key={rule.id}>
      <p>{rule.requirement}</p>
      <p>{source ? <a className="inline-link" href={originalPath(projectId, source.id)}>{source.file_name}</a> : "Guidance file"} · {rule.locator}</p>
      <p>{target}</p>
    </li>;
  })}</ul>;
}
