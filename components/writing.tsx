"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Node, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Bold, BookOpen, Check, Italic, Quote, Save } from "lucide-react";
import type { CitationOption } from "@/lib/citations";
import { projectRequest } from "@/lib/api-client";
import { citedSourceIds, draftSchema, projectPath, sourcePath, type Draft } from "@/lib/workflow";
import { EttaAvatar, EttaHeading, Modal, UserSuppliedBadge, VerificationBadge } from "@/components/primitives";

const format = StarterKit.configure({
  blockquote: false, bulletList: false, code: false, codeBlock: false,
  dropcursor: false, heading: false, horizontalRule: false, link: false,
  listItem: false, listKeymap: false, orderedList: false, strike: false,
  underline: false, trailingNode: false,
});

function citationExtension(options: Map<string, CitationOption>, projectId: string) {
  return Node.create({
    name: "citation",
    inline: true,
    group: "inline",
    atom: true,
    marks: "",
    addAttributes: () => ({ sourceId: { default: null } }),
    renderHTML({ node }) {
      const id = String(node.attrs.sourceId);
      const source = options.get(id);
      if (!source) return ["span", { class: "inline-citation", contenteditable: "false" }, "Unresolved citation"];
      return ["a", {
        class: "inline-citation", href: sourcePath(projectId, id), contenteditable: "false",
        ...(source.status === "user-supplied" ? { title: "User-supplied citation", "aria-label": source.inline + " · User supplied" } : {}),
      }, source.inline];
    },
  });
}

export function Writing({ id, title, heading, document, version, citations }: {
  id: string; title: string; heading: string; document: Draft; version: number; citations: CitationOption[];
}) {
  const [status, setStatus] = useState<"saved" | "changed" | "saving" | "failed">("saved");
  const [message, setMessage] = useState("");
  const [picker, setPicker] = useState(false);
  const [etta, setEtta] = useState(false);
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState(citations[0]?.id ?? "");
  const [activeIds, setActiveIds] = useState(() => citedSourceIds(document));
  const draftVersion = useRef(version);
  const cursor = useRef<number | null>(null);
  const busy = useRef(false);
  const options = useMemo(() => new Map(citations.map((item) => [item.id, item])), [citations]);
  const extension = useMemo(() => citationExtension(options, id), [options, id]);

  const editor = useEditor({
    extensions: [format, extension],
    content: document,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: "manuscript-input", "aria-label": "Literature review draft", role: "textbox", "aria-multiline": "true" },
    },
    onUpdate({ editor }) {
      const current = draftSchema.safeParse(editor.getJSON());
      if (current.success) setActiveIds(citedSourceIds(current.data));
      setStatus(busy.current ? "saving" : "changed");
      setMessage("");
    },
  });
  const formatting = useEditorState({
    editor,
    selector: ({ editor }) => ({ bold: editor?.isActive("bold"), italic: editor?.isActive("italic") }),
  });

  async function saveDraft() {
    if (!editor || busy.current) return;
    const current = editor.getJSON();
    if (!draftSchema.safeParse(current).success) {
      setStatus("failed");
      setMessage("This draft exceeds the supported size or contains unsupported formatting.");
      return;
    }
    busy.current = true;
    setStatus("saving");
    setMessage("");
    try {
      const response = await projectRequest<{ version: number }>(id, "PATCH", {
        document: current, version: draftVersion.current,
      });
      draftVersion.current = response.version;
      setStatus(JSON.stringify(editor.getJSON()) === JSON.stringify(current) ? "saved" : "changed");
    } catch (error) {
      setStatus("failed");
      setMessage(error instanceof Error ? error.message : "Your draft couldn’t be saved.");
    } finally {
      busy.current = false;
    }
  }

  function openPicker() {
    if (!editor) return;
    cursor.current = editor.state.selection.to;
    setFilter("");
    setPicker(true);
  }

  function insertCitation() {
    if (!editor || !options.has(chosen)) return;
    let position = cursor.current ?? editor.state.selection.to;
    const lookBehind = (to: number) => editor.state.doc.textBetween(Math.max(0, to - 1), to, "", " ");
    if (/[.!?]/.test(lookBehind(position))) position -= 1;
    const content: JSONContent[] = [];
    if (/\S/.test(lookBehind(position))) content.push({ type: "text", text: " " });
    content.push({ type: "citation", attrs: { sourceId: chosen } });
    if (!editor.commands.insertContentAt(position, content)) return;
    setPicker(false);
    void saveDraft();
  }

  const filtered = citations.filter(({ title }) => title.toLowerCase().includes(filter.trim().toLowerCase()));
  const preview = filtered.find((item) => item.id === chosen);
  const used = activeIds.flatMap((sourceId) => {
    const item = options.get(sourceId);
    return item ? [item] : [];
  }).sort((a, b) => a.bibliography.localeCompare(b.bibliography));

  const ettaBody = (
    <>
      <p className="scope"><strong>Project</strong><span>{title}</span></p>
      <p className="scope"><strong>Current section</strong><span>Literature review</span></p>
      <p className="etta-note">Use a saved reference from this project. Check the metadata and whether the available text supports the sentence you are citing.</p>
      <Link className="inline-link" href={projectPath(id, "literature")}><BookOpen size={17} aria-hidden="true" />Review sources</Link>
    </>
  );

  return (
    <section>
      <header className="page-heading heading-actions">
        <div><h1>Literature review</h1><p>Draft · APA 7</p></div>
        <button className="button secondary" type="button" disabled={!editor || status === "saving" || status === "saved"}
          onClick={() => void saveDraft()}><Save size={17} aria-hidden="true" />Save draft</button>
      </header>
      {message && <p className="notice warning" role="alert">{message}</p>}
      <div className="split writing">
        <div>
          <div className="editor-toolbar" aria-label="Draft tools">
            <span className="type-style">Body</span>
            <button className="icon-button" type="button" aria-label="Bold" aria-pressed={formatting?.bold ?? false} disabled={!editor}
              onClick={() => editor?.chain().focus().toggleBold().run()}><Bold size={19} aria-hidden="true" /></button>
            <button className="icon-button" type="button" aria-label="Italic" aria-pressed={formatting?.italic ?? false} disabled={!editor}
              onClick={() => editor?.chain().focus().toggleItalic().run()}><Italic size={19} aria-hidden="true" /></button>
            <button className="button mint" type="button" disabled={!editor || status === "saving"} onClick={openPicker}>
              <Quote size={18} aria-hidden="true" />Insert citation
            </button>
            <button className="icon-button etta-mobile" type="button" aria-label="Ask Etta" onClick={() => setEtta(true)}><EttaAvatar /></button>
          </div>
          <article className="panel manuscript">
            <h2>{heading}</h2>
            <EditorContent editor={editor} />
            {!editor && <p className="editor-loading" role="status">Opening draft…</p>}
            {used.length > 0 && (
              <section className="references">
                <h3>References</h3>
                <ol>{used.map((item) => (
                  <li key={item.id}>
                    {item.bibliography}
                    {item.status === "user-supplied" && <> <UserSuppliedBadge /></>}
                    <Link href={sourcePath(id, item.id)} className="inline-link">View saved source<span className="sr-only"> {item.title}</span></Link>
                  </li>
                ))}</ol>
              </section>
            )}
          </article>
          <div className="draft-status" role="status">
            <span className={"badge " + (status === "saved" ? "success" : "neutral")}>
              {status === "saved" && <Check size={15} aria-hidden="true" />}
              {{ saved: "Saved", changed: "Unsaved changes", saving: "Saving…", failed: "Draft needs saving" }[status]}
            </span>
            {used.length > 0 && <span className="badge neutral">Claim support unassessed</span>}
          </div>
        </div>
        <aside className="panel etta-desktop"><EttaHeading />{ettaBody}</aside>
      </div>
      {etta && <Modal title={<><EttaAvatar size={32} />Ask Etta</>} onClose={() => setEtta(false)}>{ettaBody}</Modal>}
      {picker && (
        <Modal title="Insert citation" onClose={() => setPicker(false)}>
          {citations.length ? (
            <>
              <p>Choose a verified or user-supplied reference saved to this project.</p>
              <label className="field picker-filter">Search saved references
                <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} />
              </label>
              <fieldset className="picker-options">
                <legend className="sr-only">Saved references</legend>
                {filtered.map((item) => (
                  <label className="reference-option" key={item.id}>
                    <input type="radio" name="citation" checked={item.id === chosen} onChange={() => setChosen(item.id)} />
                    <span>{item.title}<small>{item.inline}</small></span>
                    {item.status === "user-supplied" ? <UserSuppliedBadge /> : <VerificationBadge status="verified" />}
                  </label>
                ))}
                {!filtered.length && <p>No saved references match your search.</p>}
              </fieldset>
              {preview && <div className="citation-preview"><strong>APA 7 preview</strong><p>{preview.inline}</p></div>}
              <div className="dialog-actions">
                <button className="button secondary" type="button" onClick={() => setPicker(false)}>Cancel</button>
                <button className="button primary" type="button" onClick={insertCitation} disabled={!preview}>
                  <Quote size={17} aria-hidden="true" />Insert citation
                </button>
              </div>
            </>
          ) : <div className="no-citations"><p>Save a verified or user-supplied source to enable insertion.</p>
            <Link href={projectPath(id, "literature")} className="button primary">Find sources</Link></div>}
        </Modal>
      )}
    </section>
  );
}
