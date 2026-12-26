import { SaxesParser } from "saxes";
import { wordNamespaces } from "./word-numbering.ts";
import { footnoteText } from "./workflow.ts";

// Accept plain paragraphs and harmless formatting only. Dropping just the
// unsupported runs of a note could change the meaning of the remaining text.
const children = new Map<string, Set<string>>([
  ["footnote", new Set(["p"])],
  ["p", new Set(["pPr", "r", "bookmarkStart", "bookmarkEnd", "proofErr"])],
  ["r", new Set(["rPr", "t", "footnoteRef", "tab", "br", "cr"])],
  ["pPr", new Set(["pStyle", "rPr", "spacing", "ind", "jc", "tabs", "bidi", "keepNext", "keepLines",
    "widowControl", "contextualSpacing", "textAlignment", "snapToGrid", "suppressAutoHyphens"])],
  ["tabs", new Set(["tab"])],
  ["rPr", new Set(["rStyle", "rFonts", "b", "bCs", "i", "iCs", "u", "sz", "szCs", "color", "highlight",
    "lang", "rtl", "cs", "vertAlign", "noProof", "spacing", "kern", "position", "shd", "snapToGrid"])],
]);

export function readWordFootnotes(bytes: Uint8Array | undefined): Map<string, string> {
  const notes = new Map<string, string>();
  if (!bytes?.byteLength || bytes.byteLength > 2 * 1024 * 1024) return notes;

  const seen = new Map<string, string>();
  const stack: string[] = [];
  let note: { id: string; text: string[]; hasParagraph: boolean } | undefined;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => { throw new Error("Word document declarations are unsupported."); });
  parser.on("opentag", tag => {
    const parent = stack.at(-1);
    const name = tag.local;
    stack.push(name);
    if (!parent) {
      if (!wordNamespaces.has(tag.uri) || name !== "footnotes") throw new Error("Invalid Word footnotes part.");
      return;
    }
    if (!wordNamespaces.has(tag.uri)) { note = undefined; return; }
    if (stack.length === 2) {
      if (name !== "footnote") return;
      const attr = (key: string) => Object.values(tag.attributes).find(a => a.local === key && wordNamespaces.has(a.uri))?.value;
      const id = attr("id");
      if (!id || !/^\d+$/.test(id)) return;
      // Even an unsupported or empty duplicate makes the reference ambiguous.
      const key = id.replace(/^0+(?=\d)/, "");
      const previous = seen.get(key);
      if (previous !== undefined) { notes.delete(previous); return; }
      seen.set(key, id);
      if ((attr("type") ?? "normal") === "normal") note = { id, text: [], hasParagraph: false };
      return;
    }
    if (!note) return;
    if (!children.get(parent)?.has(name)) { note = undefined; return; }
    if (name === "p") {
      if (note.hasParagraph) note.text.push("\n");
      note.hasParagraph = true;
    }
    if (parent === "r" && name === "tab") note.text.push("\t");
    if (name === "br" || name === "cr") note.text.push("\n");
  });
  function text(value: string) {
    if (note && stack.at(-1) === "t") note.text.push(value);
    else if (value.trim()) {
      if (stack.length < 2) throw new Error("Unexpected text in Word footnotes part.");
      note = undefined;
    }
  }
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", () => {
    if (stack.length === 2 && note) {
      const parsed = footnoteText.safeParse(note.text.join(""));
      if (parsed.success) notes.set(note.id, parsed.data);
      note = undefined;
    }
    stack.pop();
  });
  try {
    parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
    return notes;
  } catch {
    // A malformed optional part must not supply even its earlier notes.
    return new Map<string, string>();
  }
}
