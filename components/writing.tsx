"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Node, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { NodeSelection } from "@tiptap/pm/state";
import { Bold, BookOpen, Check, Italic, Quote, Save, SearchCheck } from "lucide-react";
import type { CitationOption } from "@/lib/citations";
import { projectRequest } from "@/lib/api-client";
import type { AuditSource, CitationLocation } from "@/lib/citation-audit";
import { readClaimSpan } from "@/lib/claims";
import { citationStyleLabels, citedSourceIds, defaultCitationStyle, draftSchema,
  projectPath, sourcePath, type CitationStyle, type Draft } from "@/lib/workflow";
import { CitationStyleSelect, EttaAvatar, EttaHeading, Modal, UserSuppliedBadge, VerificationBadge } from "@/components/primitives";
import { ClaimCheck, type SelectedClaim } from "@/components/claim-check";
import { CitationAudit } from "@/components/citation-audit";
import { ChapterOutline } from "@/components/chapter-outline";
import { outlineEdit, SectionHeading } from "@/components/section-heading";
import { outlineOf, reviseOutline, type OutlineChange } from "@/lib/outline";

const format = StarterKit.configure({
  blockquote: false, bulletList: false, code: false, codeBlock: false,
  dropcursor: false, heading: false, horizontalRule: false, link: false,
  listItem: false, listKeymap: false, orderedList: false, strike: false,
  underline: false, trailingNode: false,
});

function createCitationPresentation(options: Record<CitationStyle, Map<string, CitationOption>>, projectId: string,
  initialStyle: CitationStyle) {
  let style = initialStyle;
  const views = new Set<() => void>();
  const lookup = (id: string) => options[style].get(id);
  const linkAttributes = (source: CitationOption) => source.status === "user-supplied"
    ? { title: "User-supplied citation", "aria-label": source.inline + " · User supplied" } : {};
  const unresolved = "Unresolved citation";
  const extension = Node.create({
    name: "citation",
    inline: true,
    group: "inline",
    atom: true,
    marks: "",
    addAttributes: () => ({ sourceId: { default: null } }),
    renderHTML({ node }) {
      const id = String(node.attrs.sourceId);
      const source = lookup(id);
      if (!source) return ["span", { class: "inline-citation", contenteditable: "false" }, unresolved];
      return ["a", {
        class: "inline-citation", href: sourcePath(projectId, id), contenteditable: "false",
        ...linkAttributes(source),
      }, source.inline];
    },
    renderText({ node }) {
      return lookup(String(node.attrs.sourceId))?.inline ?? unresolved;
    },
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement("a");
        dom.className = "inline-citation";
        dom.contentEditable = "false";
        let current = node;

        function redraw() {
          const source = lookup(String(current.attrs.sourceId));
          dom.textContent = source?.inline ?? unresolved;
          dom.removeAttribute("href");
          dom.removeAttribute("title");
          dom.removeAttribute("aria-label");
          if (!source) return;
          dom.setAttribute("href", sourcePath(projectId, source.id));
          for (const [name, value] of Object.entries(linkAttributes(source))) {
            if (value) dom.setAttribute(name, value);
          }
        }

        views.add(redraw);
        redraw();
        return {
          dom,
          update(next) {
            if (next.type !== current.type) return false;
            current = next;
            redraw();
            return true;
          },
          ignoreMutation: () => true,
          destroy() { views.delete(redraw); },
        };
      };
    },
  });
  return {
    extension,
    setStyle(nextStyle: CitationStyle) {
      style = nextStyle;
      for (const redraw of views) redraw();
    },
  };
}

export function Writing({ id, title, document, version, initialCitationStyle = defaultCitationStyle, citationOptions, auditSources }: {
  id: string; title: string; document: Draft; version: number;
  initialCitationStyle?: CitationStyle;
  citationOptions: Record<CitationStyle, CitationOption[]>;
  auditSources: AuditSource[];
}) {
  const [status, setStatus] = useState<"saved" | "changed" | "saving" | "failed">("saved");
  const [message, setMessage] = useState("");
  const [picker, setPicker] = useState(false);
  const [auditDraft, setAuditDraft] = useState<Draft | null>(null);
  const [claimCheck, setClaimCheck] = useState<{ selection: SelectedClaim | null } | null>(null);
  const [savedRevision, setSavedRevision] = useState(version);
  const [etta, setEtta] = useState(false);
  const [filter, setFilter] = useState("");
  const [citationStyle, setCitationStyle] = useState(initialCitationStyle);
  const [chosen, setChosen] = useState(citationOptions[initialCitationStyle][0]?.id ?? "");
  const [activeIds, setActiveIds] = useState(() => citedSourceIds(document));
  const [structuredDraft, setStructuredDraft] = useState(document);
  const [currentSection, setCurrentSection] = useState(() => {
    const firstParagraph = document.content.findIndex(({ type }) => type === "paragraph");
    const earlier = firstParagraph > 0 ? document.content[firstParagraph - 1] : undefined;
    return earlier?.type === "sectionHeading" ? earlier.attrs.id : outlineOf(document)[0]?.id ?? "";
  });
  const draftVersion = useRef(version);
  const cursor = useRef<number | null>(null);
  const busy = useRef(false);
  const optionsByStyle = useMemo(() => ({
    apa: new Map(citationOptions.apa.map((item) => [item.id, item])),
    harvard1: new Map(citationOptions.harvard1.map((item) => [item.id, item])),
  }), [citationOptions]);
  const citations = citationOptions[citationStyle];
  const options = optionsByStyle[citationStyle];
  const [presentation] = useState(() => createCitationPresentation(optionsByStyle, id, initialCitationStyle));

  const editor = useEditor({
    extensions: [format, SectionHeading, presentation.extension],
    content: document,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: "manuscript-input", "aria-label": "Research manuscript", role: "textbox", "aria-multiline": "true" },
    },
    onUpdate({ editor }) {
      const current = draftSchema.safeParse(editor.getJSON());
      if (current.success) setActiveIds(citedSourceIds(current.data));
      setStatus(busy.current ? "saving" : "changed");
      setMessage("");
    },
    onSelectionUpdate({ editor }) {
      const selected = editor.state.selection.$from.index(0);
      for (let index = Math.min(selected, editor.state.doc.childCount - 1); index >= 0; index--) {
        const node = editor.state.doc.child(index);
        if (node.type.name === "sectionHeading") { setCurrentSection(String(node.attrs.id)); break; }
      }
    },
  });
  const formatting = useEditorState({
    editor,
    selector: ({ editor }) => ({ bold: editor?.isActive("bold"), italic: editor?.isActive("italic") }),
  });

  async function saveDraft(nextStyle = citationStyle) {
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
        document: current, version: draftVersion.current, citationStyle: nextStyle,
      });
      draftVersion.current = response.version;
      setSavedRevision(response.version);
      if (nextStyle !== citationStyle) {
        presentation.setStyle(nextStyle);
        setCitationStyle(nextStyle);
      }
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
    if (editor.state.selection.$from.parent.type.name !== "paragraph") {
      setMessage("Choose a paragraph or use Write here before inserting a citation.");
      return;
    }
    cursor.current = editor.state.selection.to;
    setFilter("");
    setPicker(true);
  }

  function openClaimCheck() {
    if (!editor) return;
    if (status !== "saved") {
      setMessage("Save the draft before checking a claim.");
      return;
    }
    const { $from, $to, empty } = editor.state.selection;
    const block = $from.index(0);
    if (empty || $from.depth !== 1 || $to.depth !== 1 || $to.index(0) !== block || $from.parent.type.name !== "paragraph") {
      setMessage("Select a statement from one paragraph to check its support.");
      return;
    }
    const parsed = draftSchema.safeParse(editor.getJSON());
    const paragraph = parsed.success ? parsed.data.content.slice(0, block).filter(({ type }) => type === "paragraph").length : -1;
    const span = { paragraph, from: $from.parentOffset, to: $to.parentOffset };
    const selected = parsed.success ? readClaimSpan(parsed.data, span) : null;
    const sourceIds = selected?.sources.filter((sourceId) => options.has(sourceId));
    if (!selected || !sourceIds?.length) {
      setMessage("Select claim text from a paragraph with a saved citation.");
      return;
    }
    setMessage("");
    setClaimCheck({ selection: { text: selected.text, span, sourceIds, version: draftVersion.current } });
  }

  function openCitationAudit() {
    if (!editor) return;
    const draft = draftSchema.safeParse(editor.getJSON());
    if (!draft.success) {
      setMessage("The citation audit needs a draft with supported formatting.");
      return;
    }
    setAuditDraft(draft.data);
  }

  function jumpToCitation({ paragraph, offset }: CitationLocation) {
    if (!editor) return;
    let position = 0;
    let block = 0;
    editor.state.doc.forEach((node, start) => {
      if (node.type.name === "paragraph" && block++ === paragraph) position = start + 1 + offset;
    });
    setAuditDraft(null);
    if (position > 0) requestAnimationFrame(() => {
      editor.chain().setNodeSelection(position).focus().scrollIntoView().run();
    });
  }

  function goToSection(id: string, write = false) {
    if (!editor) return;
    let position = -1;
    let after = -1;
    let hasParagraph = false;
    editor.state.doc.forEach((node, start, index) => {
      if (node.type.name !== "sectionHeading" || node.attrs.id !== id) return;
      position = start;
      after = start + node.nodeSize;
      hasParagraph = editor.state.doc.maybeChild(index + 1)?.type.name === "paragraph";
    });
    if (position < 0) return;
    setCurrentSection(id);
    if (write) {
      const chain = editor.chain();
      if (!hasParagraph) chain.insertContentAt(after, { type: "paragraph" });
      chain.setTextSelection(after + 1).focus().scrollIntoView().run();
      return;
    }
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)));
    const heading = editor.view.nodeDOM(position);
    if (heading instanceof HTMLElement) {
      heading.scrollIntoView({ block: "nearest" });
      heading.focus({ preventScroll: true });
    }
  }

  function changeOutline(change: OutlineChange) {
    if (!editor || busy.current) return false;
    const current = draftSchema.safeParse(editor.getJSON());
    if (!current.success) {
      setMessage("Save a supported draft before changing its outline.");
      return false;
    }
    const next = reviseOutline(current.data, change);
    if (!draftSchema.safeParse(next).success) {
      setMessage("The outline can contain up to 75 sections. Use a title of 1–120 characters.");
      return false;
    }
    if (!editor.chain().setMeta(outlineEdit, true).setMeta("addToHistory", false).setContent(next).run()) return false;
    setStructuredDraft(next);
    setCurrentSection(change.id);
    return true;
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
  const unresolved = activeIds.length - used.length;
  const sectionTitle = outlineOf(structuredDraft).find(({ id }) => id === currentSection)?.title ?? "Manuscript";

  const ettaBody = (
    <>
      <p className="scope"><strong>Project</strong><span>{title}</span></p>
      <p className="scope"><strong>Current section</strong><span>{sectionTitle}</span></p>
      <p className="etta-note">Use a saved reference from this project. Check the metadata and whether the available text supports the sentence you are citing.</p>
      <Link className="inline-link" href={projectPath(id, "literature")}><BookOpen size={17} aria-hidden="true" />Review sources</Link>
    </>
  );

  return (
    <section>
      <header className="page-heading heading-actions">
        <div><h1>Write</h1><p>{title}</p></div>
        <div className="draft-actions">
          <CitationStyleSelect value={citationStyle} disabled={!editor || status === "saving"}
            onChange={(style) => void saveDraft(style)} />
          <button className="button secondary" type="button" disabled={!editor || status === "saving" || status === "saved"}
            onClick={() => void saveDraft()}><Save size={17} aria-hidden="true" />Save draft</button>
        </div>
      </header>
      {message && <p className="notice warning" role="alert">{message}</p>}
      <div className="split writing writing-layout">
        <div className="writing-side">
          <ChapterOutline document={structuredDraft} current={currentSection} disabled={!editor || status === "saving"}
            onNavigate={goToSection} onWrite={(id) => goToSection(id, true)} onChange={changeOutline} />
          <aside className="panel etta-desktop"><EttaHeading />{ettaBody}</aside>
        </div>
        <div className="writing-canvas">
          <div className="editor-toolbar" aria-label="Draft tools">
            <span className="type-style">Body</span>
            <button className="icon-button" type="button" aria-label="Bold" aria-pressed={formatting?.bold ?? false} disabled={!editor}
              onClick={() => editor?.chain().focus().toggleBold().run()}><Bold size={19} aria-hidden="true" /></button>
            <button className="icon-button" type="button" aria-label="Italic" aria-pressed={formatting?.italic ?? false} disabled={!editor}
              onClick={() => editor?.chain().focus().toggleItalic().run()}><Italic size={19} aria-hidden="true" /></button>
            <button className="button mint" type="button" disabled={!editor || status === "saving"} onClick={openPicker}>
              <Quote size={18} aria-hidden="true" />Insert citation
            </button>
            <button className="button secondary" type="button" disabled={!editor || status === "saving"}
              onMouseDown={(event) => event.preventDefault()} onClick={openClaimCheck}>
              <SearchCheck size={17} aria-hidden="true" />Check claim
            </button>
            <button className="icon-button etta-mobile" type="button" aria-label="Ask Etta" onClick={() => setEtta(true)}><EttaAvatar /></button>
          </div>
          <article className="panel manuscript" aria-label="Continuous manuscript">
            <EditorContent editor={editor} />
            {!editor && <p className="editor-loading" role="status">Opening draft…</p>}
            {used.length > 0 && (
              <section className="references">
                <h3>Cited references</h3>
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
            {unresolved > 0 && <span className="badge warning">
              {unresolved === 1 ? "1 cited reference needs review" : unresolved + " cited references need review"}
            </span>}
            <button className="text-button inline-link" disabled={!editor} type="button" onClick={openCitationAudit}>Citation audit</button>
            <button className="text-button inline-link" type="button" onClick={() => setClaimCheck({ selection: null })}>Saved claim checks</button>
          </div>
        </div>
      </div>
      {etta && <Modal title={<><EttaAvatar size={32} />Ask Etta</>} onClose={() => setEtta(false)}>{ettaBody}</Modal>}
      {claimCheck && <ClaimCheck projectId={id} selected={claimCheck.selection} citations={citations} sources={auditSources}
        currentVersion={savedRevision} onClose={() => setClaimCheck(null)} />}
      {auditDraft && <CitationAudit projectId={id} draft={auditDraft} sources={auditSources} saved={status === "saved"}
        onJump={jumpToCitation} onClose={() => setAuditDraft(null)} />}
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
              {preview && <div className="citation-preview"><strong>{citationStyleLabels[citationStyle]} preview</strong><p>{preview.inline}</p></div>}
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
