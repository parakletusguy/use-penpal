import { isDeepStrictEqual } from "node:util";
import type { Draft, DraftSection } from "./workflow.ts";

function sections(document: Draft) {
  type Entry = DraftSection["attrs"] & {
    words: number; citations: number; tables: number; figures: number; blocks: Draft["content"];
  };
  const result = new Map<string, Entry>();
  let section: Entry | undefined;
  for (const block of document.content) {
    if (block.type === "sectionHeading") {
      section = { ...block.attrs, words: 0, citations: 0, tables: 0, figures: 0, blocks: [] };
      result.set(section.id, section);
    } else if (section && block.type === "manuscriptTable") {
      if (block.attrs.figure === "bar") section.figures++;
      else section.tables++;
      section.blocks.push(block);
    } else if (section && block.type === "paragraph" && block.content) {
      // The editor adds default list attributes on first save. Ignore those and blank placeholders.
      section.blocks.push(block.attrs?.listKind ? block : { type: "paragraph", content: block.content });
      let prose = "";
      for (const node of block.content) {
        if (node.type === "citation") section.citations++;
        prose += node.type === "text" ? node.text : " ";
      }
      section.words += prose.match(/\S+/gu)?.length ?? 0;
    }
  }
  return result;
}

// Compare stable section IDs so a reorder never attributes another chapter’s text to this one.
// Revisions have no per-keystroke timestamps. Show all changed sections in manuscript order.
export function draftOverview(current: Draft, previous?: Draft) {
  const before = previous && sections(previous);
  return Array.from(sections(current).values(), ({ blocks, ...entry }) => {
    const old = before?.get(entry.id);
    const changed = Boolean(before && (!old || old.title !== entry.title ||
      old.level !== entry.level || !isDeepStrictEqual(old.blocks, blocks)));
    return { ...entry, changed };
  });
}
