"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Node, type Editor } from "@tiptap/core";
import type { Node as EditorNode } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Modal } from "@/components/primitives";
import { draftSchema, footnotePlainText, footnoteText } from "@/lib/workflow";

export type FootnoteEdit = { document: EditorNode; position: number; note?: string; number?: number };

// Numbers belong to the current view. Reordering sections or deleting a note
// should never rewrite the other notes or generate another saved revision.
function numberFootnotes(doc: EditorNode) {
  const markers: Decoration[] = [];
  doc.descendants((node, position) => {
    if (node.type.name !== "footnote") return;
    const number = markers.length + 1;
    markers.push(Decoration.node(position, position + node.nodeSize,
      { "data-footnote-number": String(number) }, { footnoteNumber: number }));
  });
  return DecorationSet.create(doc, markers);
}

export const ManuscriptFootnote = Node.create<{ onEdit: (edit: FootnoteEdit) => void }>({
  name: "footnote", group: "inline", inline: true, atom: true, marks: "",
  addOptions: () => ({ onEdit: () => undefined }),
  addAttributes: () => ({ note: { default: "", rendered: false, parseHTML: () => null } }),
  parseHTML: () => [{ tag: "sup[data-penpal-footnote]", getAttrs(element) {
    const parsed = footnoteText.safeParse(element.textContent);
    return parsed.success ? { note: parsed.data } : false;
  } }],
  renderHTML({ node }) {
    return ["sup", { "data-penpal-footnote": "" }, String(node.attrs.note)];
  },
  renderText: ({ node }) => footnotePlainText(String(node.attrs.note)),
  addProseMirrorPlugins: () => [new Plugin<DecorationSet>({
    state: {
      init: (_, state) => numberFootnotes(state.doc),
      apply: (transaction, current) => transaction.docChanged ? numberFootnotes(transaction.doc) : current,
    },
    props: { decorations(state) { return this.getState(state); } },
    // A formatting selection may span a marker. Keep marks on the surrounding text only.
    appendTransaction(transactions, _previous, state) {
      if (!transactions.some(transaction => transaction.docChanged)) return null;
      const tr = state.tr;
      state.doc.descendants((node, position) => {
        if (node.type.name === "footnote" && node.marks.length) tr.removeMark(position, position + node.nodeSize);
      });
      return tr.docChanged ? tr : null;
    },
  })],
  addNodeView() {
    const { onEdit } = this.options;
    return ({ node, getPos, editor, decorations }) => {
      const dom = document.createElement("button");
      dom.className = "inline-footnote";
      dom.type = "button";
      dom.contentEditable = "false";
      dom.setAttribute("aria-haspopup", "dialog");
      let number: number | undefined;
      function show(current: EditorNode, markers: readonly Decoration[]) {
        const ordinal = markers.find(marker => marker.spec.footnoteNumber)?.spec.footnoteNumber;
        number = typeof ordinal === "number" ? ordinal : undefined;
        dom.textContent = String(number ?? "*");
        dom.title = String(current.attrs.note);
        dom.setAttribute("aria-label", number ? "Edit footnote " + number : "Edit footnote");
      }
      show(node, decorations);
      dom.onclick = () => {
        const position = getPos();
        if (typeof position !== "number" || editor.isDestroyed) return;
        const doc = editor.state.doc;
        const current = doc.nodeAt(position);
        if (current?.type === node.type) onEdit({ position, document: doc, number, note: String(current.attrs.note) });
      };
      return {
        dom,
        update(next, markers) {
          if (next.type !== node.type) return false;
          show(next, markers);
          return true;
        },
        stopEvent: () => true,
        ignoreMutation: () => true,
      };
    };
  },
});

export function applyFootnote(editor: Editor, edit: FootnoteEdit, note: string | null) {
  const { position } = edit;
  const doc = editor.state.doc;
  if (!doc.eq(edit.document) || doc.resolve(position).parent.type.name !== "paragraph") {
    return "The draft changed. Copy your note before closing, then reopen the current paragraph.";
  }
  const transaction = editor.state.tr;
  if (edit.note !== undefined) {
    const marker = doc.nodeAt(position);
    if (marker?.type.name !== "footnote" || marker.attrs.note !== edit.note) {
      return "This footnote changed. Copy your note before closing and reopen the marker.";
    }
    if (note === null) transaction.delete(position, position + marker.nodeSize);
    else transaction.setNodeMarkup(position, undefined, { note });
  } else if (note !== null) {
    transaction.insert(position, editor.schema.nodes.footnote.create({ note }));
  } else return "Choose a footnote to remove.";
  const draft = draftSchema.safeParse(transaction.doc.toJSON());
  if (!draft.success || JSON.stringify(draft.data).length > 195_000) {
    return "The draft cannot fit this change. Copy your note before closing or shorten it and try again.";
  }
  transaction.setSelection(TextSelection.create(transaction.doc, position + (note === null ? 0 : 1)));
  editor.view.dispatch(transaction.scrollIntoView());
  return null;
}

export function ManuscriptFootnoteDialog({ edit, onClose, onSave }: {
  edit: FootnoteEdit; onClose: () => void; onSave: (note: string | null) => string | null;
}) {
  const [note, setNote] = useState(edit.note ?? "");
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const hint = useId();
  const editing = edit.note !== undefined;
  useEffect(() => { field.current?.focus(); }, []);
  return <Modal title={editing ? "Edit footnote" + (edit.number ? " " + edit.number : "") : "Insert footnote"} onClose={onClose}>
    <form className="form-stack" onSubmit={event => {
      event.preventDefault();
      const parsed = footnoteText.safeParse(note);
      if (!parsed.success) {
        setError("Enter 1–1,000 characters of plain text.");
        field.current?.focus();
        return;
      }
      setError(onSave(parsed.data) ?? "");
    }}>
      <label className="field">Footnote text
        <textarea ref={field} value={note} rows={5} required maxLength={1000} aria-describedby={hint}
          onChange={event => setNote(event.target.value)} />
      </label>
      <p id={hint}>Use up to 1,000 characters. PenPal numbers footnotes in manuscript order.</p>
      {error && <p className="notice warning" role="alert">{error}</p>}
      <div className="dialog-actions">
        {editing && <button type="button" className="button secondary"
          onClick={() => setError(onSave(null) ?? "")}>Remove footnote</button>}
        <button type="button" className="button secondary" onClick={onClose}>Cancel</button>
        <button type="submit" className="button primary">{editing ? "Save footnote" : "Insert footnote"}</button>
      </div>
    </form>
  </Modal>;
}
