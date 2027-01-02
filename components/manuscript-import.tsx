"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { ManuscriptTableContent } from "@/components/manuscript-table";
import { Modal } from "@/components/primitives";
import { listCounter } from "@/lib/list-marker";
import { requestJson } from "@/lib/api-client";
import { guessImportMapping, importedBlocks, manuscriptMaxBytes,
  type ImportTarget, type ManuscriptImport, type ManuscriptImportSummary } from "@/lib/manuscript-import";
import type { DraftRevision } from "@/lib/revision-model";
import { footnotePlainText, type DraftSection } from "@/lib/workflow";

const states = { ready: "Ready to map", partial: "Some content needs review", "needs-text": "No text to map",
  failed: "Extraction failed", archived: "Original archived" };
type Archive = { imports: ManuscriptImportSummary[]; next: number | null };
type Preview = { manuscript: ManuscriptImport; extractionId?: string };
const refreshableWord = (file: ManuscriptImport) => file.format === "docx" && file.purpose === "manuscript"
  && (file.state === "ready" || file.state === "partial");
const formatError = (error: unknown) => error instanceof Error ? error.message : "The request could not be completed.";

export function ManuscriptImportDialog({ projectId, version, outline, canApply, onApply, onClose }: {
  projectId: string;
  version: number;
  outline: DraftSection["attrs"][];
  canApply: boolean;
  onApply: (revision: DraftRevision, fileName: string) => void;
  onClose: () => void;
}) {
  const path = "/api/projects/" + projectId + "/imports";
  const [archive, setArchive] = useState<Archive>();
  const [refresh, setRefresh] = useState(0);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const manuscript = preview?.manuscript;
  const extractionId = preview?.extractionId;
  const [mapping, setMapping] = useState<ImportTarget[]>([]);
  const [mappingState, setMappingState] = useState<"suggested" | "edited" | "reset-approved">("suggested");
  const [working, setWorking] = useState<"upload" | "open" | "more" | "apply" | "refresh-word" | null>(null);
  const [error, setError] = useState("");
  const attempt = useRef<{ key: string; operationId: string } | null>(null);
  const chosen = mapping.filter(({ kind }) => kind !== "skip").length;

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<Archive>(path, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setArchive(result); })
      .catch((failure: unknown) => { if (!controller.signal.aborted) setError(formatError(failure)); });
    return () => controller.abort();
  }, [path, refresh]);

  function open(file: ManuscriptImport, refreshedId?: string) {
    const suggested = file.sections.map(({ heading }) => guessImportMapping(heading, outline));
    setPreview({ manuscript: file, extractionId: refreshedId });
    setMapping(suggested);
    setMappingState("suggested");
    attempt.current = null;
  }

  async function perform(task: NonNullable<typeof working>, operation: () => Promise<void>) {
    if (working) return;
    setWorking(task);
    setError("");
    try { await operation(); }
    catch (failure) {
      setError(task === "refresh-word" ? "Your previous preview and mapping are unchanged. " + formatError(failure) : formatError(failure));
    }
    finally { setWorking(null); }
  }

  function upload() {
    const file = selectedFile;
    if (!file) return;
    if (file.size < 1 || file.size > manuscriptMaxBytes) {
      setError("Choose a nonempty manuscript up to 3 MB.");
      return;
    }
    void perform("upload", async () => {
      const result = await requestJson<Preview>(path, {
        method: "POST", headers: {
          "Content-Type": "application/octet-stream", "X-PenPal-File-Name": encodeURIComponent(file.name),
        }, body: file, signal: AbortSignal.timeout(30_000),
      });
      open(result.manuscript);
      setSelectedFile(null);
      setRefresh((value) => value + 1);
    });
  }

  function refreshWord() {
    if (!manuscript || !refreshableWord(manuscript) || extractionId || mappingState === "edited") return;
    void perform("refresh-word", async () => {
      if (mappingState === "reset-approved") setMappingState("edited");
      const result = await requestJson<Preview>(path + "/" + manuscript.id, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh-word" }), signal: AbortSignal.timeout(30_000),
      });
      const file = result.manuscript;
      if (file?.id !== manuscript.id || !refreshableWord(file) || !Array.isArray(file.sections) || !file.sections.length
        || file.sections.some(section => typeof section?.heading !== "string" || !Array.isArray(section.paragraphs))
        || !Array.isArray(file.notices) || typeof result.extractionId !== "string" || !result.extractionId.trim()) {
        throw new Error("The refreshed preview could not be verified. Try again.");
      }
      open(file, result.extractionId);
    });
  }

  function apply() {
    if (!manuscript || !canApply || !chosen || working) return;
    const file = manuscript;
    const key = JSON.stringify([file.id, version, mapping, ...(extractionId ? [extractionId] : [])]);
    if (attempt.current?.key !== key) attempt.current = { key, operationId: crypto.randomUUID() };
    const operationId = attempt.current.operationId;
    void perform("apply", async () => {
      const result = await requestJson<{ revision: DraftRevision }>(path + "/" + file.id, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version, operationId, mapping, ...(extractionId && { extractionId }) }),
        signal: AbortSignal.timeout(25_000),
      });
      onApply(result.revision, file.file_name);
    });
  }

  return <Modal title="Import manuscript" onClose={onClose} dismissible={!working}>
    <p>Choose a DOCX, text-based PDF, or UTF-8 TXT file up to 3 MB.</p>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {!manuscript && <>
      <form className="form-stack import-upload" onSubmit={(event) => { event.preventDefault(); upload(); }}>
        <label className="field">Manuscript file
          <input type="file" accept=".docx,.pdf,.txt" required disabled={Boolean(working)}
            onChange={(event) => setSelectedFile(event.target.files?.[0] ?? null)} />
        </label>
        <div><button className="button primary" type="submit" disabled={!selectedFile || Boolean(working)}>
          <Upload size={16} aria-hidden="true" />{working === "upload" ? "Uploading and extracting…" : "Upload and review"}
        </button></div>
        {working === "upload" && <p role="status">Saving the original and extracting text…</p>}
      </form>
      {archive && archive.imports.length > 0 && <section className="import-archive">
        <h3>Saved imports</h3>
        <ul>{archive.imports.map((item) => <li key={item.id}>
          <button type="button" className="text-button inline-link" disabled={Boolean(working)}
            onClick={() => void perform("open", async () => {
              const { manuscript } = await requestJson<Preview>(path + "/" + item.id, { signal: AbortSignal.timeout(20_000) });
              open(manuscript);
            })}>{item.file_name}</button>
          <span className="badge neutral">{states[item.state]}</span>
        </li>)}</ul>
        {archive.next !== null && <button type="button" className="button secondary" disabled={Boolean(working)}
          onClick={() => void perform("more", async () => {
            const result = await requestJson<Archive>(path + "?offset=" + archive.next, { signal: AbortSignal.timeout(20_000) });
            setArchive({ imports: [...archive.imports, ...result.imports], next: result.next });
          })}>Earlier imports</button>}
      </section>}
    </>}
    {manuscript && <div className="import-review">
      <header className="import-file">
        <div><h3>{manuscript.file_name}</h3><span className="badge neutral">{states[manuscript.state]}</span></div>
        <a className="inline-link" href={path + "/" + manuscript.id + "?download=1"} download>
          <Download size={16} aria-hidden="true" />Download original
        </a>
      </header>
      {refreshableWord(manuscript) && (extractionId
        ? <p role="status">Word preview refreshed. Check the section destinations. PenPal rescans the original when you add the text to your draft.</p>
        : <div className="form-stack import-upload">
          <p>PenPal rescans the original Word file and rebuilds the preview to recover supported footnotes.
            Only a successful refresh resets the mapping. Your archived file and draft stay unchanged.</p>
          {mappingState !== "suggested" && <label className="export-confirmation">
            <input type="checkbox" checked={mappingState === "reset-approved"} disabled={Boolean(working)}
              onChange={(event) => setMappingState(event.target.checked ? "reset-approved" : "edited")} />
            Reset my section destinations and new chapter titles if the refresh succeeds.
          </label>}
          <div><button type="button" className="button secondary" disabled={Boolean(working) || mappingState === "edited"}
            onClick={refreshWord}>Refresh Word preview</button></div>
          {working === "refresh-word" && <p role="status">Rescanning the original Word file…</p>}
        </div>)}
      {manuscript.notices.map((notice) => <p key={notice} className="notice warning">{notice}</p>)}
      {manuscript.sections.length > 0 && <form onChange={() => setMappingState("edited")}
        onSubmit={(event) => { event.preventDefault(); apply(); }}>
        <h3>Map extracted text</h3>
        <p>Choose where the text belongs. Adding it creates a new revision and keeps the existing chapter content.</p>
        <p>Imported citations are plain text. Link them to saved sources in PenPal as you review the draft.</p>
        <ol className="import-sections">{manuscript.sections.map((section, index) => {
          const target = mapping[index];
          const figures = section.tables?.filter(entry => entry.table.figure === "bar").length ?? 0;
          const tables = (section.tables?.length ?? 0) - figures;
          const notes = section.footnotes?.length ?? 0;
          const marker = listCounter();
          return <li key={index} className="panel import-section">
            <div>
              <h4>{section.heading}</h4>
              <details><summary>{section.paragraphs.length} {section.paragraphs.length === 1 ? "paragraph" : "paragraphs"}
                {tables ? ` · ${tables} ${tables === 1 ? "table" : "tables"}` : ""}
                {figures ? ` · ${figures} ${figures === 1 ? "figure" : "figures"}` : ""}
                {notes ? ` · ${notes} ${notes === 1 ? "footnote" : "footnotes"}` : ""}</summary>
                {importedBlocks(section).map((block, position) => {
                  const item = marker(block.type === "paragraph" ? block.attrs?.listKind : undefined);
                  if (block.type === "manuscriptTable") return <ManuscriptTableContent table={block.attrs} key={position} />;
                  return block.type === "paragraph" && <p key={position}>
                    {item && item.label + " "}{block.content?.map(node => node.type === "text" ? node.text :
                      node.type === "footnote" ? footnotePlainText(node.attrs.note) : "\n").join("")}
                  </p>;
                })}
              </details>
            </div>
            <div className="form-stack">
              <label className="field">Destination for {section.heading}
                <select value={target.kind === "section" ? "section:" + target.id : target.kind} disabled={Boolean(working)}
                  onChange={(event) => {
                    const value = event.target.value;
                    const next: ImportTarget = value === "new" ? { kind: "new", title: section.heading }
                      : value.startsWith("section:") ? { kind: "section", id: value.slice(8) } : { kind: "skip" };
                    setMapping((previous) => previous.map((entry, position) => position === index ? next : entry));
                  }}>
                  <option value="skip">Skip this section</option>
                  {outline.map(({ id, title }) => <option value={"section:" + id} key={id}>{title}</option>)}
                  <option value="new">Add a new chapter</option>
                </select>
              </label>
              {target.kind === "new" && <label className="field">New chapter title
                <input value={target.title} maxLength={120} required disabled={Boolean(working)}
                  onChange={(event) => {
                    const title = event.target.value;
                    setMapping((previous) => previous.map((entry, position) => position === index ? { kind: "new", title } : entry));
                  }} />
              </label>}
            </div>
          </li>;
        })}</ol>
        <p role="status">{chosen} selected · {mapping.length - chosen} skipped</p>
        {!canApply && <p className="notice warning">Save the open draft before adding imported text.</p>}
        <button className="button primary" type="submit" disabled={!chosen || !canApply || Boolean(working)}>
          {working === "apply" ? "Adding to draft…" : "Add selected text to draft"}
        </button>
      </form>}
      <button type="button" className="text-button inline-link import-back" disabled={Boolean(working)}
        onClick={() => { setPreview(undefined); setMapping([]); setError(""); }}>Back to saved imports</button>
    </div>}
  </Modal>;
}
