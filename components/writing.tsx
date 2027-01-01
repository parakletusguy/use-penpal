"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Node, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { Node as EditorNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { Bold, BookOpen, ChartBar, Check, Download, History, Italic, List, ListOrdered, Quote, Save, SearchCheck, Table2 } from "lucide-react";
import { citationLabels, citationPicker, referenceOrder, type CitationChoice, type CitationOption } from "@/lib/citation-labels";
import { ProjectRequestError, projectRequest } from "@/lib/api-client";
import { matchesCitedSource, type AuditSource, type CitationLocation } from "@/lib/citation-audit";
import { readClaimSpan, type ClaimSpan } from "@/lib/claims";
import { citationStyleLabels, citationStyleSchema, citedSourceIds, defaultCitationStyle, draftSchema, draftVersionSchema,
  projectPath, sourcePath, type CitationStyle, type Draft } from "@/lib/workflow";
import { CitationStyleSelect, EttaAvatar, EttaHeading, Modal, UserSuppliedBadge, VerificationBadge } from "@/components/primitives";
import { ClaimCheck, type SelectedClaim } from "@/components/claim-check";
import { CitationAudit } from "@/components/citation-audit";
import { ParagraphLists, toggleParagraphList } from "@/components/paragraph-lists";
import { ChapterOutline } from "@/components/chapter-outline";
import { DraftRecovery, draftRecoveryText } from "@/components/draft-recovery";
import { outlineEdit, SectionHeading } from "@/components/section-heading";
import { outlineOf, reviseOutline, type OutlineChange } from "@/lib/outline";
import { readLocalDraft, type DraftSession } from "@/lib/local-draft";
import { IncompatibleDraft } from "@/components/incompatible-draft";
import { isRedundantAutosave, type DraftRevision, type PendingSave } from "@/lib/revision-model";
import { RevisionHistory } from "@/components/revision-history";
import { ManuscriptImportDialog } from "@/components/manuscript-import";
import { ManuscriptExportDialog } from "@/components/manuscript-export";
import { ManuscriptTable, ManuscriptTableDialog } from "@/components/manuscript-table";
import { applyFootnote, ManuscriptFootnote, ManuscriptFootnoteDialog, type FootnoteEdit } from "@/components/manuscript-footnote";
import type { ManuscriptTableAttrs } from "@/lib/manuscript-table";
import { ManuscriptAlignmentDialog } from "@/components/manuscript-alignment";
import { AnalysisToDraft } from "@/components/analysis-to-draft";
import { resultsBlocks, type ResultsPreview, type ResultsTableChoice } from "@/lib/analysis-writing";
import { ManuscriptPreparationDialog } from "@/components/manuscript-preparation";
import { WritingSuggestionDialog, WritingSuggestionsList, type SelectedWriting } from "@/components/writing-suggestion";
import { readWritingSelection, type WritingSuggestion } from "@/lib/writing-suggestions";

const format = StarterKit.configure({
  blockquote: false, bulletList: false, code: false, codeBlock: false,
  dropcursor: false, heading: false, horizontalRule: false, link: false,
  listItem: false, listKeymap: false, orderedList: false, strike: false,
  underline: false, trailingNode: false,
});

function createCitationPresentation(initial: Map<string, CitationOption>, projectId: string) {
  let options = initial;
  const views = new Set<() => void>();
  const lookup = (id: string) => options.get(id);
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
          // Let a focused citation use native link keys without editing the manuscript.
          stopEvent: event => dom.hasAttribute("href")
            && (event.type === "keydown" || event.type === "keypress" || event.type === "keyup"),
          ignoreMutation: () => true,
          destroy() { views.delete(redraw); },
        };
      };
    },
  });
  return {
    extension,
    setOptions(next: Map<string, CitationOption>) {
      options = next;
      for (const redraw of views) redraw();
    },
  };
}

type SaveState = "saved" | "changed" | "saving" | "offline" | "failed" | "conflict";

function DraftNotice({ message }: { message: string }) {
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    // The page behind a modal is inert. Let the dialog close and focus return
    // before publishing the result to the screen reader.
    const timer = window.setTimeout(() => setAnnouncement(message), 250);
    return () => window.clearTimeout(timer);
  }, [message]);

  return (
    <>
      {message && <p className="notice" aria-hidden="true">{message}</p>}
      <p className="sr-only" role="status" aria-atomic="true">{announcement}</p>
    </>
  );
}

function referencesIn(activeIds: string[], options: Map<string, CitationOption>) {
  return activeIds.flatMap((sourceId) => options.get(sourceId) ?? []).sort(referenceOrder);
}

function CitedReferences({ projectId, items }: { projectId: string; items: CitationOption[] }) {
  if (items.length === 0) return null;
  return (
    <section className="references">
      <h3>Cited references</h3>
      <ol>{items.map((item) => (
        <li key={item.id}>
          {item.bibliography}
          {item.status === "user-supplied" && <> <UserSuppliedBadge /></>}
          <Link href={sourcePath(projectId, item.id)} className="inline-link">View saved source<span className="sr-only"> {item.title}</span></Link>
        </li>
      ))}</ol>
    </section>
  );
}

type WritingProps = {
  id: string; ownerId: string; title: string; document: Draft; version: number;
  profileTopic: string; profileReviews: string[]; requestedSection?: string; requestedParagraph?: { paragraph: number; version: number }; requestedAudit: boolean;
  recheck?: string;
  requestedCitation?: string | null;
  initialCitationStyle?: CitationStyle;
  completedStudy: boolean; analysis?: ResultsPreview | null;
  citationOptions: Record<CitationStyle, CitationOption[]>;
  auditSources: AuditSource[];
  suggestionsAvailable: boolean; claimsAvailable: boolean;
  abstractSourceIds: string[];
};

export function Writing(props: WritingProps) {
  return <WritingSession key={props.ownerId + ":" + props.id} {...props} />;
}

function WritingSession(props: WritingProps) {
  const { ownerId, id } = props;
  const [snapshot, setSnapshot] = useState<{ copy: ReturnType<typeof readLocalDraft>; online: boolean }>();
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setSnapshot({ copy: readLocalDraft(ownerId, id), online: navigator.onLine });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [ownerId, id]);

  // Render the same shell on the server and first client render. Mount the editor
  // only after this account's copy has been checked, including any pending save.
  // The saved references need no local copy, so they stay readable while it opens.
  if (!snapshot) {
    const style = props.initialCitationStyle ?? defaultCitationStyle;
    const cited = citedSourceIds(props.document);
    const options = new Map(citationLabels(props.citationOptions[style], cited).map((item) => [item.id, item]));
    return (
      <article className="panel manuscript" aria-label="Saved manuscript">
        <p className="editor-loading" role="status">Opening draft…</p>
        <CitedReferences projectId={id} items={referencesIn(cited, options)} />
      </article>
    );
  }
  if (snapshot.copy.status === "unsupported") return <IncompatibleDraft title={props.title} copy={snapshot.copy} />;
  return <WritingEditor {...props} draftSession={snapshot.copy} online={snapshot.online} />;
}

function WritingEditor({ id, title, document: savedDocument, version, initialCitationStyle = defaultCitationStyle, citationOptions, auditSources,
  profileTopic, profileReviews, requestedSection, requestedParagraph, requestedAudit, requestedCitation, recheck, analysis, completedStudy, suggestionsAvailable, claimsAvailable,
  abstractSourceIds, draftSession, online }: WritingProps & { draftSession: DraftSession; online: boolean }) {
  const local = draftSession.draft;
  const document = local?.document ?? savedDocument;
  const startingStyle = local?.citationStyle ?? initialCitationStyle;
  // Only one version ahead could be our own save with a missing receipt.
  const initialConflict = Boolean(local && local.baseVersion !== version &&
    !(local.pending && local.baseVersion + 1 === version));
  const [status, setStatus] = useState<SaveState>(initialConflict ? "conflict" : !local ? "saved" : online ? "changed" : "offline");
  const [editCount, setEditCount] = useState(0);
  const [history, setHistory] = useState(false);
  const [exportVersion, setExportVersion] = useState<number | null>(null);
  const [alignmentVersion, setAlignmentVersion] = useState<number | null>(null);
  const [preparationVersion, setPreparationVersion] = useState<number | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [tableEdit, setTableEdit] = useState<{ position: number; document: EditorNode; table?: ManuscriptTableAttrs; startFigure?: boolean }>();
  const [footnoteEdit, setFootnoteEdit] = useState<FootnoteEdit>();
  const [draftNotice, setDraftNotice] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [localStored, setLocalStored] = useState(draftSession.status !== "unavailable");
  const [message, setMessage] = useState(initialConflict ? "A newer revision has been saved. Your unsaved draft is open in this tab." : "");
  const [picker, setPicker] = useState(false);
  const [auditDraft, setAuditDraft] = useState<Draft | null>(null);
  const savedChecks = useRef<HTMLButtonElement>(null);
  const [claimCheck, setClaimCheck] = useState<{ selection: SelectedClaim | null; draft?: Draft; snapshot?: EditorNode; target?: string } | null>(null);
  const [writingReview, setWritingReview] = useState<{ selection: SelectedWriting; saved?: WritingSuggestion } | null>(null);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [savedRevision, setSavedRevision] = useState(version);
  const [etta, setEtta] = useState(false);
  const [filter, setFilter] = useState("");
  const [citationStyle, setCitationStyle] = useState(startingStyle);
  const [choice, setChoice] = useState<CitationChoice>();
  const [activeIds, setActiveIds] = useState(() => citedSourceIds(document));
  const [structuredDraft, setStructuredDraft] = useState(document);
  const [currentSection, setCurrentSection] = useState(() => {
    const firstParagraph = document.content.findIndex(({ type }) => type === "paragraph");
    const earlier = firstParagraph > 0 ? document.content[firstParagraph - 1] : undefined;
    return earlier?.type === "sectionHeading" ? earlier.attrs.id : outlineOf(document)[0]?.id ?? "";
  });
  const draftVersion = useRef(local?.baseVersion ?? version);
  const confirmed = useRef({ version, document: savedDocument, citationStyle: initialCitationStyle });
  const cursor = useRef<number | null>(null);
  const busy = useRef(false);
  const pendingSave = useRef<PendingSave | null>(local?.pending ?? null);
  const selectedStyle = useRef(startingStyle);
  const saveConflict = useRef(initialConflict);
  const active = useRef(false);
  const citations = useMemo(() => citationLabels(citationOptions[citationStyle], activeIds),
    [citationOptions, citationStyle, activeIds]);
  const options = useMemo(() => new Map(citations.map((item) => [item.id, item])), [citations]);
  const sources = useMemo(() => new Map(auditSources.map((source) => [source.id, source])), [auditSources]);
  const pickerState = useMemo(() => citationPicker(citations, requestedCitation, choice), [citations, requestedCitation, choice]);
  const [presentation] = useState(() => createCitationPresentation(options, id));
  useLayoutEffect(() => { presentation.setOptions(options); }, [presentation, options]);
  const [tableExtension] = useState(() => ManuscriptTable.configure({ onEdit: (editor, position, table) => {
    setTableEdit({ position, document: editor.state.doc, table });
  } }));

  const [footnoteExtension] = useState(() => ManuscriptFootnote.configure({ onEdit: setFootnoteEdit }));

  const editor = useEditor({
    extensions: [format, ParagraphLists, SectionHeading, presentation.extension, tableExtension, footnoteExtension],
    content: document,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: "manuscript-input", "aria-label": "Research manuscript", role: "textbox", "aria-multiline": "true" },
    },
    onUpdate({ editor }) {
      const current = draftSchema.safeParse(editor.getJSON());
      if (current.success) {
        const ids = citedSourceIds(current.data);
        setActiveIds((previous) => previous.length === ids.length && previous.every((id, i) => ids[i] === id) ? previous : ids);
        remember(current.data);
      } else setLocalStored(false);
      setEditCount((value) => value + 1);
      setDraftNotice("");
      if (!saveConflict.current) {
        setStatus(busy.current ? "saving" : navigator.onLine ? "changed" : "offline");
        setMessage("");
      }
    },
    onSelectionUpdate({ editor }) {
      const selected = editor.state.selection.$from.index(0);
      for (let index = Math.min(selected, editor.state.doc.childCount - 1); index >= 0; index--) {
        const node = editor.state.doc.child(index);
        if (node.type.name === "sectionHeading") { setCurrentSection(String(node.attrs.id)); break; }
      }
    },
  });

  function openFootnote() {
    if (!editor) return;
    const selection = editor.state.selection;
    if (!(selection instanceof TextSelection) || !selection.empty || selection.$from.parent.type.name !== "paragraph") {
      setMessage("Place the cursor in a paragraph without selecting text to insert a footnote.");
      return;
    }
    setMessage("");
    setFootnoteEdit({ document: editor.state.doc, position: selection.from });
  }

  function saveFootnote(note: string | null) {
    if (!editor || editor.isDestroyed || !footnoteEdit || saveConflict.current) {
      return "The draft is unavailable or has a conflicting revision. Copy your note before closing.";
    }
    if (busy.current) return "The draft is saving. Try again when it finishes.";
    const error = applyFootnote(editor, footnoteEdit, note);
    if (error) return error;
    setFootnoteEdit(undefined);
    setDraftNotice(note === null ? "Footnote removed." : footnoteEdit.note === undefined ? "Footnote inserted." : "Footnote updated.");
    requestAnimationFrame(() => { if (!editor.isDestroyed) editor.view.focus(); });
    return null;
  }

  function openTable(startFigure = false) {
    if (!editor) return;
    const { $to, to } = editor.state.selection;
    setTableEdit({ position: $to.depth ? $to.after(1) : to, document: editor.state.doc, startFigure });
  }

  function saveTable(table: ManuscriptTableAttrs | null) {
    if (!editor || !tableEdit || !editor.state.doc.eq(tableEdit.document)) return "The draft changed. Reopen the table or figure to edit the current draft.";
    const { position } = tableEdit;
    const transaction = editor.state.tr;
    if (tableEdit.table) {
      if (table) transaction.setNodeMarkup(position, undefined, table);
      else transaction.delete(position, position + 1);
    } else if (table) {
      const node = editor.schema.nodes.manuscriptTable.create(table);
      transaction.insert(position, node);
      if (position === tableEdit.document.content.size) transaction.insert(position + node.nodeSize, editor.schema.nodes.paragraph.create());
    }
    const candidate = draftSchema.safeParse(transaction.doc.toJSON());
    if (!candidate.success || JSON.stringify(candidate.data).length > 195_000) return "This content exceeds the draft limits. Try fewer rows or shorter cells.";
    editor.view.dispatch(transaction.scrollIntoView());
    setTableEdit(undefined);
    return null;
  }
  const formatting = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor?.isActive("bold"), italic: editor?.isActive("italic"),
      bullet: editor?.isActive("paragraph", { listKind: "bullet" }),
      number: editor?.isActive("paragraph", { listKind: "number" }),
      paragraph: editor?.isActive("paragraph"),
    }),
  });
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function remember(draft: Draft) {
    setLocalStored(draftSession.store({ baseVersion: draftVersion.current, document: draft,
      citationStyle: selectedStyle.current, pending: pendingSave.current }));
  }

  function applyStyle(style: CitationStyle) {
    selectedStyle.current = style;
    setCitationStyle(style);
  }

  function displayDraft(draft: Draft, style: CitationStyle) {
    if (!editor || editor.isDestroyed) return false;
    try {
      const applied = editor.chain().setMeta(outlineEdit, true).setMeta("addToHistory", false)
        .setContent(draft, { emitUpdate: false, errorOnInvalidContent: true }).run();
      if (!applied) return false;
    } catch {
      return false;
    }
    applyStyle(style);
    cursor.current = null;
    setActiveIds(citedSourceIds(draft));
    setStructuredDraft(draft);
    setCurrentSection(outlineOf(draft)[0]?.id ?? "");
    return true;
  }

  function getCurrentDraft() {
    return editor ? draftSchema.safeParse(editor.getJSON()) : null;
  }

  async function saveDraft(nextStyle = selectedStyle.current, origin: PendingSave["origin"] = "manual") {
    if (!editor || busy.current || saveConflict.current) return;
    const current = getCurrentDraft();
    if (!current?.success && !pendingSave.current) {
      setStatus("failed");
      setMessage("This draft exceeds the supported size or contains unsupported formatting.");
      return;
    }
    if (nextStyle !== selectedStyle.current) applyStyle(nextStyle);
    if (origin === "autosave" && current?.success && isRedundantAutosave(confirmed.current, {
      baseVersion: draftVersion.current, document: current.data,
      citationStyle: selectedStyle.current, pending: pendingSave.current,
    })) {
      setLocalStored(draftSession.store(null));
      setStatus("saved");
      setMessage("");
      return;
    }
    if (!pendingSave.current && current?.success) pendingSave.current = {
      document: current.data, version: draftVersion.current, citationStyle: selectedStyle.current,
      operationId: crypto.randomUUID(), origin,
    };
    const sent = pendingSave.current;
    if (!sent) return;
    if (current?.success) remember(current.data);
    if (!navigator.onLine) { setStatus("offline"); return; }
    busy.current = true;
    setStatus("saving");
    setMessage("");
    try {
      const response = await projectRequest<{ version: number; currentVersion?: number }>(id, "PATCH", sent, AbortSignal.timeout(20_000));
      if (!active.current) return;
      if (saveConflict.current || !draftVersionSchema.safeParse(response?.version).success ||
          response.version !== sent.version + 1 ||
          response.version < Math.max(version, confirmed.current.version, response.currentVersion ?? 0)) {
        saveConflict.current = true;
        setStatus("conflict");
        setMessage("This save could not be confirmed as the latest revision. Review your local edits before reopening the draft.");
        return;
      }
      pendingSave.current = null;
      confirmed.current = { version: response.version, document: sent.document, citationStyle: sent.citationStyle };
      draftVersion.current = response.version;
      setSavedRevision(response.version);
      const latest = getCurrentDraft();
      if (!latest?.success) {
        setStatus("failed");
        setMessage("The previous revision saved. The latest edit exceeds the supported size or formatting.");
      } else if (JSON.stringify(latest.data) !== JSON.stringify(sent.document) || selectedStyle.current !== sent.citationStyle) {
        remember(latest.data);
        setStatus("changed");
      } else {
        draftSession.store(null);
        setStatus("saved");
      }
    } catch (error) {
      if (!active.current) return;
      const conflict = saveConflict.current || (error instanceof ProjectRequestError && error.status === 409);
      if (error instanceof ProjectRequestError && error.status < 500) pendingSave.current = null;
      saveConflict.current = conflict;
      const latest = getCurrentDraft();
      if (latest?.success) remember(latest.data);
      const disconnected = !navigator.onLine || error instanceof TypeError;
      setStatus(conflict ? "conflict" : disconnected ? "offline" : "failed");
      if (!disconnected) setMessage(error instanceof Error ? error.message : "Your draft couldn’t be saved.");
    } finally {
      busy.current = false;
    }
  }

  const autosave = useEffectEvent(() => { void saveDraft(selectedStyle.current, "autosave"); });
  useEffect(() => {
    if (!editor || status !== "changed") return;
    const timer = window.setTimeout(() => autosave(), 1500);
    return () => window.clearTimeout(timer);
  }, [editor, status, editCount]);

  const retryAfterReconnect = useEffectEvent(() => {
    if (status === "offline") void saveDraft(selectedStyle.current, "autosave");
  });
  useEffect(() => {
    const online = () => retryAfterReconnect();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);

  function matchesSavedEditor() {
    if (!editor || editor.isDestroyed || pendingSave.current ||
        draftVersion.current !== confirmed.current.version || selectedStyle.current !== confirmed.current.citationStyle) return false;
    // ProseMirror normalizes empty and differently ordered marks on load.
    // Compare documents in the same schema before replacing the live editor.
    try {
      return editor.state.doc.eq(editor.schema.nodeFromJSON(confirmed.current.document));
    } catch {
      return false;
    }
  }

  function acceptSavedRevision(revision: DraftRevision & { currentVersion?: number }) {
    if (!active.current) return false;
    const draft = draftSchema.safeParse(revision?.document);
    const style = citationStyleSchema.safeParse(revision?.citation_style);
    const next = draftVersionSchema.safeParse(revision?.version);
    // Import, restore and suggestion responses can arrive after a newer local edit.
    // Validate everything before replacing any content or clearing the recovery copy.
    if (busy.current || saveConflict.current || !matchesSavedEditor() ||
        !draft.success || !style.success || !next.success || next.data !== draftVersion.current + 1 ||
        next.data < Math.max(version, revision.currentVersion ?? 0) || !displayDraft(draft.data, style.data)) {
      saveConflict.current = true;
      setStatus("conflict");
      setDraftNotice("");
      setMessage("The new revision couldn’t safely replace this draft. Copy your text before reopening the saved project.");
      return false;
    }
    confirmed.current = { version: next.data, document: draft.data, citationStyle: style.data };
    draftVersion.current = next.data;
    setSavedRevision(next.data);
    draftSession.store(null);
    setStatus("saved");
    setMessage("");
    return true;
  }

  function openPicker() {
    if (!editor || busy.current) return;
    if (editor.state.selection.$from.parent.type.name !== "paragraph") {
      setMessage("Choose a paragraph or use Write here before inserting a citation.");
      return;
    }
    cursor.current = editor.state.selection.to;
    setDraftNotice("");
    setFilter("");
    setPicker(true);
  }

  function openSavedChecks(target?: string) {
    if (!editor) return;
    // Return keyboard focus to the same control when a linked dialog closes.
    if (target) savedChecks.current?.focus();
    setClaimCheck({ selection: null, draft: getCurrentDraft()?.data, snapshot: editor.state.doc, target });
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
    const heading = parsed.data?.content.slice(0, block).reverse().find(node => node.type === "sectionHeading");
    setClaimCheck({ selection: { text: selected.text, span, sourceIds, sectionId: heading?.attrs.id ?? null,
      version: draftVersion.current } });
  }

  function openWritingSuggestion() {
    if (!editor || !suggestionsAvailable) return;
    setEtta(false);
    if (status !== "saved") {
      setMessage("Save the draft before requesting a writing suggestion.");
      return;
    }
    const { $from, $to, empty } = editor.state.selection;
    const block = $from.index(0);
    if (empty || $from.depth !== 1 || $to.depth !== 1 || $to.index(0) !== block || $from.parent.type.name !== "paragraph") {
      setMessage("Select text within one saved paragraph to ask Etta for an edit.");
      return;
    }
    const parsed = getCurrentDraft();
    if (!parsed?.success) return;
    const paragraph = parsed.data.content.slice(0, block).filter(({ type }) => type === "paragraph").length;
    const span = { paragraph, from: $from.parentOffset, to: $to.parentOffset };
    const selected = readWritingSelection(parsed.data, span);
    if (!selected) {
      setMessage("Select 8–900 characters with matching formatting. Leave citation markers, footnotes and line breaks outside the selection.");
      return;
    }
    setMessage("");
    setDraftNotice("");
    const abstracts = auditSources.filter(({ id }) => selected.sourceIds.includes(id) && abstractSourceIds.includes(id))
      .map(({ id, title }) => ({ id, title }));
    setWritingReview({ selection: { original: selected.original, section: selected.section, span, abstracts, version: draftVersion.current } });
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

  function paragraphStart(paragraph: number) {
    let position = 0;
    let block = 0;
    editor?.state.doc.forEach((node, start) => {
      if (node.type.name === "paragraph" && block++ === paragraph) position = start + 1;
    });
    return position;
  }

  function jumpToClaim({ paragraph, from, to }: ClaimSpan) {
    setClaimCheck(null);
    requestAnimationFrame(() => {
      if (!editor || editor.isDestroyed) return;
      const start = paragraphStart(paragraph);
      if (!start || !claimCheck?.snapshot?.eq(editor.state.doc)) {
        setMessage("The draft changed. Reopen saved claim checks to find the wording again.");
        return;
      }
      editor.chain().setTextSelection({ from: start + from, to: start + to }).focus().scrollIntoView().run();
    });
  }

  function jumpToCitation({ paragraph, offset }: CitationLocation) {
    if (!editor) return;
    const start = paragraphStart(paragraph);
    const position = start ? start + offset : 0;
    setAuditDraft(null);
    if (position > 0) requestAnimationFrame(() => {
      editor.chain().setNodeSelection(position).focus().scrollIntoView().run();
    });
  }

  function jumpToSavedParagraph(targetParagraph: number, checkedVersion: number) {
    if (!editor || status !== "saved" || draftVersion.current !== checkedVersion) {
      setMessage("The draft changed. Reopen the review to find the current paragraph.");
      return;
    }
    let paragraph = 0;
    let position = 0;
    editor.state.doc.forEach((node, start) => {
      if (node.type.name === "paragraph" && ++paragraph === targetParagraph) position = start + 1;
    });
    if (position > 0) requestAnimationFrame(() => {
      editor.chain().setTextSelection(position).focus().scrollIntoView().run();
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
      chain.setTextSelection(after + 1).scrollIntoView().run();
      // The focus command waits for the next frame, which drops keys typed straight after "Write here".
      editor.view.focus();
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
    if (next === current.data) {
      setMessage("The outline changed. Choose a section again.");
      return false;
    }
    if (!draftSchema.safeParse(next).success) {
      setMessage("The outline can contain up to 75 sections. Use a title of 1–120 characters.");
      return false;
    }
    if (!editor.chain().setMeta(outlineEdit, true).setMeta("addToHistory", false).setContent(next).run()) return false;
    setStructuredDraft(next);
    setCurrentSection(change.id);
    return true;
  }

  function insertResults(section: string, table: ResultsTableChoice) {
    if (!analysis || !completedStudy || !editor || busy.current || pendingSave.current || saveConflict.current ||
        status !== "saved" || draftVersion.current !== savedRevision) return "Save the current revision before adding results.";
    const doc = editor.state.doc;
    if (table === "frequency" && !analysis.frequencyTable) {
      return "The saved frequency table is unavailable. Reopen this run before inserting results.";
    }
    if (doc.textContent.includes(analysis.id)) return "This analysis is already in the draft. Check the existing run reference before adding it again.";
    let start = -1, end = -1;
    doc.forEach((node, pos) => {
      if (node.type.name !== "sectionHeading") return;
      if (start >= 0 && end < 0) end = pos;
      if (node.attrs.id === section) start = pos + node.nodeSize;
    });
    if (start < 0) return "That section changed. Choose a section from the current outline.";
    if (end < 0) end = doc.content.size;
    // Replace only an empty placeholder. An existing paragraph, list or table is never overwritten.
    const placeholder = doc.nodeAt(start);
    const empty = placeholder?.type.name === "paragraph" && !placeholder.content.size &&
      !placeholder.attrs.listKind && start + placeholder.nodeSize === end;
    const pos = empty ? start : end;
    const nodes = resultsBlocks(analysis, table).map(block => editor.schema.nodeFromJSON(block));
    const transaction = editor.state.tr.replaceWith(pos, end, nodes);
    const candidate = draftSchema.safeParse(transaction.doc.toJSON());
    if (!candidate.success || JSON.stringify(candidate.data).length > 195_000) {
      return "The results would exceed the draft limits. Try a shorter draft or leave out the table.";
    }
    transaction.setSelection(TextSelection.create(transaction.doc, pos + 1));
    editor.view.dispatch(transaction.scrollIntoView());
    editor.commands.focus();
    setCurrentSection(section);
    setDraftNotice("Added the analysis and its run reference. You can edit the text or undo the insertion.");
    void saveDraft();
    return null;
  }

  function insertCitation() {
    const citation = preview;
    if (!editor || !citation) return;
    let position = cursor.current ?? editor.state.selection.to;
    const lookBehind = (to: number) => editor.state.doc.textBetween(Math.max(0, to - 1), to, "", " ");
    if (/[.!?]/.test(lookBehind(position))) position -= 1;
    const content: JSONContent[] = [];
    if (/\S/.test(lookBehind(position))) content.push({ type: "text", text: " " });
    content.push({ type: "citation", attrs: { sourceId: citation.id } });
    if (!editor.commands.insertContentAt(position, content)) return;
    setPicker(false);
    setDraftNotice(`Inserted citation ${citation.inline}.`);
    void saveDraft();
  }

  const openRequestedLocation = useEffectEvent(() => {
    if (recheck) openSavedChecks(recheck);
    else if (requestedAudit) openCitationAudit();
    else if (requestedParagraph) jumpToSavedParagraph(requestedParagraph.paragraph, requestedParagraph.version);
    else if (requestedSection) goToSection(requestedSection);
  });
  useEffect(() => {
    if (!editor || (!requestedSection && !requestedParagraph && !requestedAudit && !recheck)) return;
    const frame = window.requestAnimationFrame(() => openRequestedLocation());
    return () => window.cancelAnimationFrame(frame);
  }, [editor, requestedSection, requestedParagraph, requestedAudit, recheck]);

  const filtered = picker ? pickerState.items.filter((item) => matchesCitedSource(sources.get(item.id) ?? null, filter)) : [];
  const preview = filtered.find((item) => item.id === pickerState.chosen);
  const used = referencesIn(activeIds, options);
  const unresolved = activeIds.length - used.length;
  const sectionTitle = outlineOf(structuredDraft).find(({ id }) => id === currentSection)?.title ?? "Manuscript";

  const ettaBody = (
    <>
      <p className="scope"><strong>Project</strong><span>{title}</span></p>
      {profileTopic && profileTopic !== title && <p className="scope"><strong>Research topic</strong><span>{profileTopic}</span></p>}
      <p className="scope"><strong>Current section</strong><span>{sectionTitle}</span></p>
      <button className="text-button inline-link" type="button" disabled={!editor || status !== "saved"} onClick={() => {
        setEtta(false);
        setMessage("");
        setAlignmentVersion(savedRevision);
      }}>Check research alignment</button>
      <button className="text-button inline-link" type="button" disabled={!editor || status !== "saved"} onClick={() => {
        setEtta(false);
        setMessage("");
        setPreparationVersion(savedRevision);
      }}>Prepare manuscript</button>
      {completedStudy && status === "saved" && <Link className="inline-link" href={projectPath(id, "data")}>
        Choose a saved analysis for Results</Link>}
      {suggestionsAvailable ? <button className="button secondary" type="button" disabled={!editor}
        onMouseDown={(event) => event.preventDefault()} onClick={openWritingSuggestion}>Ask Etta to edit</button>
        : <p className="etta-note">Writing suggestions are unavailable for this deployment.</p>}
      <button className="text-button inline-link" type="button" onClick={() => {
        setEtta(false);
        setSuggestionsOpen(true);
      }}>Review saved suggestions</button>
      <p className="etta-note">Use a saved reference from this project. Check the metadata and whether the available text supports the sentence you are citing.</p>
      <Link className="inline-link" href={projectPath(id, "literature")}><BookOpen size={17} aria-hidden="true" />Review sources</Link>
      <p><Link className="inline-link" href={projectPath(id, "profile")}>Research profile</Link></p>
    </>
  );

  return (
    <section>
      <header className="page-heading heading-actions">
        <div><h1>Write</h1><p>{title}</p></div>
        <div className="draft-actions writing-actions">
          <CitationStyleSelect value={citationStyle} disabled={!editor || status === "saving" || status === "conflict"}
            onChange={(style) => void saveDraft(style)} />
          <button className="button secondary" type="button" disabled={!editor || status === "saving" || status === "saved" || status === "conflict"}
            onClick={() => void saveDraft()}><Save size={17} aria-hidden="true" />Save draft</button>
          <button className="button secondary" type="button" onClick={() => setHistory(true)}>
            <History size={17} aria-hidden="true" />Revision history
          </button>
          <button className="button secondary" type="button" onClick={() => setExportVersion(savedRevision)}>
            <Download size={17} aria-hidden="true" />Export manuscript
          </button>
          <Link className="button secondary" href={projectPath(id, "review")}><SearchCheck size={17} aria-hidden="true" />Review manuscript</Link>
        </div>
      </header>
      {pickerState.unavailable ? <p className="notice warning" role="alert">
        This reference is unavailable. Choose another saved reference or{" "}
        <Link className="inline-link" href={projectPath(id, "literature")}>check your sources in Literature</Link>.
      </p> : pickerState.target && pickerState.chosen === pickerState.target.id && <p className="notice" role="status">
        <strong>{pickerState.target.title}</strong> is selected for citation. Place the cursor in a paragraph and choose Insert citation.
      </p>}
      {profileReviews.length > 0 && <p className="notice warning profile-banner">
        Research profile changes flagged {profileReviews.join(", ").toLowerCase()} for review.{" "}
        <Link className="inline-link" href={projectPath(id, "profile")}>Review profile changes</Link>
      </p>}
      <p className="draft-save-status" role="status">
        <span className={"badge " + (status === "saved" ? "success" : status === "conflict" ? "warning" : "neutral")}>
          {status === "saved" && <Check size={15} aria-hidden="true" />}
          {{ saved: "Saved", changed: "Unsaved changes", saving: "Saving…", failed: "Draft needs saving",
            offline: "Offline draft", conflict: "Revision conflict" }[status]}
        </span>
      </p>
      {message && <p className="notice warning" role="alert">{message}</p>}
      <DraftNotice message={draftNotice} />
      {analysis !== undefined && <AnalysisToDraft key={analysis?.id ?? "missing"} projectId={id} preview={analysis}
        sections={outlineOf(structuredDraft)} ready={Boolean(editor) && status === "saved"} version={savedRevision}
        onInsert={insertResults} />}
      <DraftRecovery editor={editor} status={status} localStored={localStored} onReview={() => setRecovery(true)} />
      <div className="split writing writing-layout">
        <div className="writing-side">
          <ChapterOutline document={structuredDraft} current={currentSection} disabled={!editor || status === "saving"}
            onNavigate={goToSection} onWrite={(id) => goToSection(id, true)} onChange={changeOutline} />
          <button className="button secondary" type="button" onClick={() => setImportOpen(true)}>Import manuscript</button>
          <aside className="panel etta-desktop"><EttaHeading />{ettaBody}</aside>
        </div>
        <div className="writing-canvas">
          <div className="editor-toolbar" aria-label="Draft tools">
            <span className="type-style">{formatting?.number || formatting?.bullet ? "List" : "Body"}</span>
            <button className="icon-button" type="button" aria-label="Bold" aria-pressed={formatting?.bold ?? false} disabled={!editor}
              onClick={() => editor?.chain().focus().toggleBold().run()}><Bold size={19} aria-hidden="true" /></button>
            <button className="icon-button" type="button" aria-label="Italic" aria-pressed={formatting?.italic ?? false} disabled={!editor}
              onClick={() => editor?.chain().focus().toggleItalic().run()}><Italic size={19} aria-hidden="true" /></button>
            <button className="icon-button" type="button" aria-label="Bulleted list" title="Bulleted list"
              aria-pressed={formatting?.bullet ?? false} disabled={!editor || !formatting?.paragraph}
              onMouseDown={event => event.preventDefault()} onClick={() => editor && toggleParagraphList(editor, "bullet")}>
              <List size={19} aria-hidden="true" />
            </button>
            <button className="icon-button" type="button" aria-label="Numbered list" title="Numbered list"
              aria-pressed={formatting?.number ?? false} disabled={!editor || !formatting?.paragraph}
              onMouseDown={event => event.preventDefault()} onClick={() => editor && toggleParagraphList(editor, "number")}>
              <ListOrdered size={19} aria-hidden="true" />
            </button>
            <button className="button mint" type="button" disabled={!editor} aria-disabled={status === "saving"} onClick={openPicker}>
              <Quote size={18} aria-hidden="true" />Insert citation
            </button>
            <button className="button secondary" type="button" disabled={!editor || status === "saving" || status === "conflict"}
              onMouseDown={event => event.preventDefault()} onClick={openFootnote}>Insert footnote</button>
            <button className="button secondary" type="button" disabled={!editor || status === "saving"} onClick={() => openTable()}>
              <Table2 size={18} aria-hidden="true" />Insert table
            </button>
            <button className="button secondary" type="button" disabled={!editor || status === "saving"} onClick={() => openTable(true)}>
              <ChartBar size={18} aria-hidden="true" />Insert figure
            </button>
            <button className="button secondary" type="button" disabled={!editor || status === "saving"}
              onMouseDown={(event) => event.preventDefault()} onClick={openClaimCheck}>
              <SearchCheck size={17} aria-hidden="true" />Check claim
            </button>
            <button className="icon-button etta-mobile" type="button" aria-label="Ask Etta"
              onMouseDown={(event) => event.preventDefault()} onClick={() => setEtta(true)}><EttaAvatar /></button>
          </div>
          <article className="panel manuscript" aria-label="Continuous manuscript">
            <EditorContent editor={editor} />
            {!editor && <p className="editor-loading" role="status">Opening draft…</p>}
            <CitedReferences projectId={id} items={used} />
          </article>
          <div className="draft-status" role="status">
            {unresolved > 0 && <span className="badge warning">
              {unresolved === 1 ? "1 cited reference needs review" : unresolved + " cited references need review"}
            </span>}
            <button className="text-button inline-link" disabled={!editor} type="button" onClick={openCitationAudit}>Citation audit</button>
            <button className="text-button inline-link" type="button" disabled={!editor} ref={savedChecks}
              onClick={() => openSavedChecks()}>
              Saved claim checks
            </button>
          </div>
        </div>
      </div>
      {history && <RevisionHistory projectId={id} savedVersion={savedRevision} canRestore={status === "saved"}
        citations={citationOptions} onRestore={acceptSavedRevision} onClose={() => setHistory(false)} onExport={(selected) => {
          setHistory(false);
          setExportVersion(selected);
        }} />}
      {exportVersion !== null && <ManuscriptExportDialog key={exportVersion} projectId={id} version={exportVersion}
        pendingEdits={status !== "saved"} onClose={() => setExportVersion(null)}
        onRecheck={editor && status === "saved" && exportVersion === savedRevision ? target => {
          setExportVersion(null);
          // Allow the export dialog to restore focus before opening Saved claim checks.
          window.requestAnimationFrame(() => {
            if (!editor.isDestroyed && draftVersion.current === exportVersion) openSavedChecks(target);
          });
        } : undefined} />}
      {footnoteEdit && <ManuscriptFootnoteDialog edit={footnoteEdit} onClose={() => setFootnoteEdit(undefined)} onSave={saveFootnote} />}
      {tableEdit && <ManuscriptTableDialog initial={tableEdit.table} startFigure={tableEdit.startFigure} onClose={() => setTableEdit(undefined)} onSave={saveTable} />}
      {alignmentVersion !== null && <ManuscriptAlignmentDialog key={alignmentVersion} projectId={id} version={alignmentVersion}
        onJump={(finding, version) => { setAlignmentVersion(null); jumpToSavedParagraph(finding.paragraph, version); }}
        onClose={() => setAlignmentVersion(null)} />}
      {preparationVersion !== null && <ManuscriptPreparationDialog key={preparationVersion} projectId={id} version={preparationVersion}
        onJump={(paragraph, version) => { setPreparationVersion(null); jumpToSavedParagraph(paragraph, version); }}
        onClose={() => setPreparationVersion(null)} />}
      {importOpen && <ManuscriptImportDialog projectId={id} version={savedRevision} outline={outlineOf(structuredDraft)}
        canApply={status === "saved" && Boolean(editor)} onClose={() => setImportOpen(false)} onApply={(revision, fileName) => {
          if (acceptSavedRevision(revision)) setDraftNotice("Added text from " + fileName + " in revision " + (revision.version + 1) + ".");
          setImportOpen(false);
        }} />}
      {recovery && <Modal title="Unsaved draft" onClose={() => setRecovery(false)}>
        <label className="field">Your unsaved text<textarea rows={9} value={editor ? draftRecoveryText(editor) : ""} readOnly /></label>
        <p>Copy any text you want to keep before opening the latest revision.</p>
        <div className="dialog-actions">
          <button className="button secondary" type="button" onClick={() => setRecovery(false)}>Keep editing here</button>
          <button className="button primary" type="button" onClick={() => {
            if (draftSession.status !== "unavailable" && !draftSession.store(null)) {
              setRecovery(false);
              setMessage("The local copy changed or browser storage is unavailable. Nothing was discarded. Copy the text before reloading.");
              return;
            }
            window.location.reload();
          }}>Discard local edits and reopen</button>
        </div>
      </Modal>}
      {etta && <Modal title={<><EttaAvatar size={32} />Ask Etta</>} onClose={() => setEtta(false)}>{ettaBody}</Modal>}
      {suggestionsOpen && <WritingSuggestionsList projectId={id} version={savedRevision} onClose={() => setSuggestionsOpen(false)}
        onReview={(saved) => {
          setSuggestionsOpen(false);
          setWritingReview({ selection: { original: saved.original, section: saved.section,
            version: saved.draft_version, span: saved.span, abstracts: [] }, saved });
        }} />}
      {writingReview && <WritingSuggestionDialog projectId={id} selected={writingReview.selection} initialSuggestion={writingReview.saved}
        canApply={status === "saved" && savedRevision === writingReview.selection.version} onClose={() => setWritingReview(null)}
        onApply={(revision, edited) => {
          if (acceptSavedRevision(revision)) {
            setDraftNotice((edited ? "Applied edited suggestion" : "Applied Etta’s suggestion") + " in revision " + (revision.version + 1) + ".");
          }
          setWritingReview(null);
        }} onReject={() => {
          setDraftNotice("Suggestion rejected.");
          setWritingReview(null);
        }} />}
      {claimCheck && <ClaimCheck projectId={id} claimsAvailable={claimsAvailable} selected={claimCheck.selection} citations={citations} sources={auditSources} abstractSourceIds={abstractSourceIds}
        currentVersion={status === "saved" ? savedRevision : null} draft={claimCheck.draft} target={claimCheck.target}
        onJump={jumpToClaim} onClose={() => setClaimCheck(null)} />}
      {auditDraft && <CitationAudit projectId={id} draft={auditDraft} sources={auditSources} saved={status === "saved"}
        onJump={jumpToCitation} onClose={() => setAuditDraft(null)} />}
      {picker && (
        <Modal title="Insert citation" onClose={() => setPicker(false)}>
          {citations.length ? (
            <>
              <p>Choose a verified or user-supplied reference saved to this project.</p>
              <label className="field picker-filter">Search saved references
                <input type="search" placeholder="Title, author or DOI" value={filter} onChange={(event) => setFilter(event.target.value)} />
              </label>
              <fieldset className="picker-options">
                <legend className="sr-only">Saved references</legend>
                {filtered.map((item) => (
                  <label className="reference-option" key={item.id}>
                    <input type="radio" name="citation" checked={item.id === pickerState.chosen}
                      onChange={() => setChoice({ requested: requestedCitation, id: item.id })} />
                    <span>{item.title}<small>{item.inline}</small>
                      {sources.get(item.id)?.doi && <small>DOI {sources.get(item.id)?.doi}</small>}
                    </span>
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
