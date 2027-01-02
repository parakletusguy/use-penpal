import { Extension, type Editor } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { listCounter, type ListKind } from "../lib/list-marker.ts";

export function toggleParagraphList(editor: Editor, kind: ListKind) {
  const current = editor.isActive("paragraph", { listKind: kind });
  return editor.chain().focus().updateAttributes("paragraph", { listKind: current ? null : kind }).run();
}

// Keep paragraph positions stable for saved claim spans, review links and citation nodes.
export const ParagraphLists = Extension.create({
  name: "paragraphLists",
  priority: 1100,
  addGlobalAttributes() {
    return [{ types: ["paragraph"], attributes: {
      listKind: {
        default: null, keepOnSplit: true,
        parseHTML: element => {
          const value = element.getAttribute("data-list-kind");
          return value === "number" || value === "bullet" ? value : null;
        },
        renderHTML: attrs => attrs.listKind ? { "data-list-kind": attrs.listKind } : {},
      },
    } }];
  },
  addKeyboardShortcuts() {
    const clearAtStart = (onlyEmpty: boolean) => {
      const { empty, $from } = this.editor.state.selection;
      if (!empty || $from.parentOffset || $from.parent.type.name !== "paragraph" || !$from.parent.attrs.listKind
        || (onlyEmpty && $from.parent.content.size)) return false;
      return this.editor.commands.updateAttributes("paragraph", { listKind: null });
    };
    return {
      Enter: () => clearAtStart(true),
      Backspace: () => clearAtStart(false),
      "Mod-Shift-7": () => toggleParagraphList(this.editor, "number"),
      "Mod-Shift-8": () => toggleParagraphList(this.editor, "bullet"),
    };
  },
  addProseMirrorPlugins: () => [new Plugin({
    props: {
      decorations(state) {
        const marker = listCounter();
        const items: Decoration[] = [];
        state.doc.forEach((node, offset) => {
          const item = marker(node.type.name === "paragraph" ? node.attrs.listKind : undefined);
          if (item) items.push(Decoration.node(offset, offset + node.nodeSize, {
            "data-list-marker": item.label,
            "aria-description": (item.kind === "number" ? "Numbered" : "Bulleted") + " list item " + item.position,
          }));
        });
        return DecorationSet.create(state.doc, items);
      },
    },
  })],
});
