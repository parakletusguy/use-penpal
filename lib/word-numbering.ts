import { SaxesParser } from "saxes";
import type { ListKind } from "./list-marker.ts";

export const wordNamespaces = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);

// Resolve only the first level of explicit decimal or bullet definitions.
// Do not fetch linked templates, images, relationships or external resources.
export function readWordNumbering(bytes?: Uint8Array) {
  const kinds = new Map<string, ListKind>();
  if (!bytes) return kinds;
  const definitions = new Map<string, ListKind>();
  const instances = new Map<string, string>();
  const seenDefinitions = new Set<string>();
  const seenInstances = new Set<string>();
  let definition: string | undefined;
  let instance: string | undefined;
  let level: string | undefined;
  let reference: string | undefined;
  let format: string | undefined;
  let marker: string | undefined;
  let unsupported = false;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => { throw new Error("Word document declarations are unsupported."); });
  parser.on("opentag", tag => {
    if (!wordNamespaces.has(tag.uri)) return;
    const attr = (key: string) => Object.values(tag.attributes).find(a => a.local === key && wordNamespaces.has(a.uri))?.value;
    if (tag.local === "abstractNum") {
      definition = attr("abstractNumId");
      marker = format = undefined;
      unsupported = definition === undefined || seenDefinitions.has(definition);
      if (definition !== undefined) {
        seenDefinitions.add(definition);
        definitions.delete(definition);
      }
    } else if (tag.local === "num") {
      instance = attr("numId");
      reference = undefined;
      unsupported = instance === undefined || seenInstances.has(instance);
      if (instance !== undefined) {
        seenInstances.add(instance);
        instances.delete(instance);
      }
    } else if (tag.local === "lvl") {
      level = attr("ilvl");
      if (instance !== undefined) unsupported = true;
    } else if (instance !== undefined) {
      if (tag.local === "abstractNumId") reference = attr("val");
      if (tag.local === "startOverride" && attr("val") !== "1") unsupported = true;
    } else if (definition !== undefined && level === "0") {
      if (tag.local === "numFmt") format = attr("val");
      if (tag.local === "lvlText") marker = attr("val");
      if (tag.local === "start" && attr("val") !== "1") unsupported = true;
    }
  });
  parser.on("closetag", tag => {
    if (!wordNamespaces.has(tag.uri)) return;
    if (tag.local === "lvl") level = undefined;
    if (tag.local === "abstractNum" && definition !== undefined) {
      if (!unsupported && format === "bullet") definitions.set(definition, "bullet");
      if (!unsupported && format === "decimal" && marker === "%1.") definitions.set(definition, "number");
      definition = undefined;
    }
    if (tag.local === "num" && instance !== undefined) {
      if (!unsupported && reference !== undefined && instance !== "0") instances.set(instance, reference);
      instance = undefined;
    }
  });
  parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
  for (const [num, id] of instances) {
    const kind = definitions.get(id);
    if (kind) kinds.set(num, kind);
  }
  return kinds;
}
