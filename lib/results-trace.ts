import { linkedResultsTable, parseAnalysisReference, matchesAnalysisReference, type AnalysisReference } from "./analysis-reference.ts";
import { frequencyExplanation } from "./analysis-explanation.ts";
import type { ResultsPreview } from "./analysis-writing.ts";
import type { ManuscriptTableAttrs } from "./manuscript-table.ts";
import type { Draft } from "./workflow.ts";

type Place = { section: string; title: string; paragraph: number };
export type ResultsLocation = Place & {
  reference: AnalysisReference;
  table?: { reference: AnalysisReference; attrs: ManuscriptTableAttrs };
  preceding: string;
  cautions: string[];
};

type Block = Draft["content"][number];
const prose = (block?: Block) => block?.type === "paragraph"
  ? (block.content ?? []).map(part => part.type === "text" ? part.text : "\uFFFC").join("").trim() : "";

// Bind an optional table only to its own immediately following reference. Keep
// standalone tables and repeated uses separate, including within one section.
export function manuscriptRuns(document: Draft, onDamaged?: (place: Place) => void) {
  const places: ResultsLocation[] = [];
  let section = "", title = "Manuscript", paragraph = 0;
  const blocks = document.content;
  for (const [index, block] of blocks.entries()) {
    if (block.type === "sectionHeading") {
      ({ id: section, title } = block.attrs);
      continue;
    }
    if (block.type === "paragraph") paragraph++;
    const isTable = block.type === "manuscriptTable";
    const text = isTable ? block.attrs.caption : prose(block);
    const reference = parseAnalysisReference(text);
    if (!reference || reference.kind !== (isTable ? "caption" : "source")) {
      // A damaged generated reference should still be visible to reviewers.
      // Avoid ordinary prose such as “Analysis run in March showed ...”.
      if (isTable ? /·\s*Run\s+[\da-f-]{8}/iu.test(text) : /^Analysis run\s+[^·]{0,80}·/iu.test(text)) {
        onDamaged?.({ section, title, paragraph: isTable ? 0 : paragraph });
      }
      continue;
    }
    if (isTable) {
      places.push({ section, title, paragraph: 0, reference, table: { reference, attrs: block.attrs },
        preceding: prose(blocks[index - 1]), cautions: [] });
      continue;
    }
    let start = index;
    const cautions: string[] = [];
    while (start > 0 && cautions.length < 8 && prose(blocks[start - 1]).startsWith("Caution · ")) {
      cautions.unshift(prose(blocks[--start]).slice("Caution · ".length));
    }
    const prior = places.at(-1);
    const adjacent = blocks[start - 1];
    const table = prior?.reference.kind === "caption" && prior.reference.id === reference.id &&
      adjacent?.type === "manuscriptTable" && prior.table?.attrs === adjacent.attrs
      ? places.pop()?.table : undefined;
    places.push({ section, title, paragraph, reference, table, cautions,
      preceding: prose(blocks[start - (table ? 2 : 1)]) });
  }
  return places;
}

// Only align numbers in the same generated sentence structure. A rewritten
// paragraph, an unrelated caption or an unlinked number still needs a reader.
function summaryChanges(draft: string, saved: string) {
  const values = (text: string) => {
    const tokens: string[] = [];
    const labels: string[] = [];
    // Keep column labels and comparison groups literal. For example the
    // groups “01” and “1” can identify different study participants.
    const skeleton = text.replace(
      /“[^”\r\n]+”|[+−-]?(?:(?:\d{1,3}(?:[,\u00a0\u2009\u202f ]\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+−-]?\d+)?/gu,
      token => {
        if (token.startsWith("“")) { labels.push(token); return "\u0001"; }
        tokens.push(token);
        return "\u0000";
      }).replace(/[^\S\n]+/gu, " ");
    return { tokens, labels, skeleton };
  };
  const current = values(draft), original = values(saved);
  if (current.skeleton !== original.skeleton || current.tokens.length !== original.tokens.length ||
      current.labels.length !== original.labels.length) return null;
  // Keep decimal precision when matching equivalent spellings, including
  // exponent notation. Rounding both values to a JS number could hide an edit.
  const decimal = (token: string) => {
    const [value, exponent = "0"] = token.replace(/[,\u00a0\u2009\u202f ]/gu, "").replaceAll("−", "-").toLowerCase().split("e");
    const [whole, fraction = ""] = value.replace(/^[+-]/u, "").split(".");
    const digits = (whole + fraction).replace(/^0+/u, "");
    if (!digits) return "0";
    const scale = Number(exponent);
    if (!Number.isSafeInteger(scale) || Math.abs(scale) > 10000) return token;
    let end = digits.length;
    while (digits[end - 1] === "0") end--;
    return (value.startsWith("-") ? "-" : "") + digits.slice(0, end) + "e" +
      (scale - fraction.length + digits.length - end);
  };
  const labels = original.labels.flatMap((value, index) => {
    const entered = current.labels[index];
    return entered === value ? [] : [{ position: index + 1, draft: entered, saved: value }];
  });
  const numbers = original.tokens.flatMap((value, index) => {
    const entered = current.tokens[index];
    return decimal(entered) === decimal(value) ? [] : [{ position: index + 1, draft: entered, saved: value }];
  });
  return { labels, numbers };
}

export function compareResults(place: ResultsLocation, preview: ResultsPreview) {
  if (place.reference.id !== preview.id) return null;
  const captionOnly = place.reference.kind === "caption";
  const warnings: string[] = [];
  if (captionOnly) warnings.push("Only the table links to this run. Add the run reference to the text for readers.");
  else if (!matchesAnalysisReference(place.reference, preview)) warnings.push("The run label or dataset revision differs.");
  if (place.table && !matchesAnalysisReference(place.table.reference, preview)) warnings.push("The table caption differs.");
  // Older frequency summaries referred to a table even when the author omitted it.
  // Normalize only that generated ending, leaving numbers and column names for comparison.
  const legacy = "The frequency table gives counts and shares of the records used.";
  const preceding = preview.frequencyTable !== undefined && place.preceding.endsWith(legacy)
    ? place.preceding.slice(0, -legacy.length) + frequencyExplanation : place.preceding;
  const edited = preceding !== preview.summary;
  const aligned = edited && !captionOnly ? summaryChanges(preceding, preview.summary) : null;
  const { numbers, labels } = aligned ?? { numbers: [], labels: [] };
  if (numbers.length) warnings.push("The numbers in this summary differ from the saved run.");
  if (labels.length) warnings.push("A column, unit or group label in the summary differs from the saved run.");
  if (edited && !aligned) warnings.push("The original summary is absent or edited. Check the values in your wording.");
  if (!captionOnly && (place.cautions.length !== preview.warnings.length ||
      place.cautions.some((value, index) => value !== preview.warnings[index]))) {
    warnings.push("The cautions beside the reference differ from the saved run.");
  }
  const changes: { row: number; column: number; draft?: string; saved?: string }[] = [];
  if (place.table) {
    const current = place.table.attrs;
    const saved = linkedResultsTable(preview, place.table.reference);
    if (!saved) warnings.push("No saved table matches this caption. Check the table type and run reference.");
    else {
      if (current.firstRowHeader !== saved.firstRowHeader) warnings.push("The table header setting differs.");
      for (let r = 0; r < Math.max(current.rows.length, saved.rows.length); r++) {
        const a = current.rows[r] ?? [], b = saved.rows[r] ?? [];
        for (let c = 0; c < Math.max(a.length, b.length); c++) {
          if (a[c] !== b[c]) changes.push({ row: r + 1, column: c + 1, draft: a[c], saved: b[c] });
        }
      }
    }
  }
  return { changes, warnings, ...(numbers.length ? { numbers } : {}), ...(labels.length ? { labels } : {}) };
}

export const resultsPageSize = 6;
export function resultsPage(places: ResultsLocation[], requested?: string) {
  const size = resultsPageSize;
  const pages = Math.max(1, Math.ceil(places.length / size));
  const page = typeof requested === "string" && /^[1-9]\d{0,2}$/.test(requested) ? Math.min(Number(requested), pages) : 1;
  const start = (page - 1) * size;
  const items = places.slice(start, start + size);
  return { page, pages, start, items, ids: Array.from(new Set(items.map(place => place.reference.id))) };
}
