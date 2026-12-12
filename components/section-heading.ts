import { Node } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";

export const outlineEdit = new PluginKey("outline-edit");

function sectionMarkers(document: ProseMirrorNode) {
  const markers: ProseMirrorNode[] = [];
  document.forEach((node) => { if (node.type.name === "sectionHeading") markers.push(node); });
  return markers;
}

export const SectionHeading = Node.create({
  name: "sectionHeading",
  group: "block",
  atom: true,
  draggable: false,
  addAttributes: () => ({ id: { default: null }, title: { default: "" }, level: { default: 1 } }),
  renderHTML({ node }) {
    return [node.attrs.level === 2 ? "h3" : "h2", {
      class: "manuscript-section-title", "data-section-level": node.attrs.level, contenteditable: "false", tabindex: "-1",
    }, node.attrs.title];
  },
  renderText({ node }) { return String(node.attrs.title); },
  addProseMirrorPlugins: () => [new Plugin({
    key: outlineEdit,
    filterTransaction(transaction, state) {
      if (!transaction.docChanged || transaction.getMeta(outlineEdit)) return true;
      const previous = sectionMarkers(state.doc);
      const current = sectionMarkers(transaction.doc);
      return previous.length === current.length && previous.every((node, index) => node.sameMarkup(current[index]));
    },
  })],
});
