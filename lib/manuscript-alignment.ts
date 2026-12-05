import type { ResearchProfile } from "./research-profile.ts";
import type { Draft, StudyMode } from "./workflow.ts";

const categories = {
  objective: { field: "objectives", label: "Objective" },
  hypothesis: { field: "hypotheses", label: "Hypothesis" },
  variable: { field: "variables", label: "Variable" },
  term: { field: "terms", label: "Key term" },
} as const;
type Category = keyof typeof categories;
type Section = { id: string; title: string };
type Location = { paragraph: number; section: Section | null; excerpt: string };
export type AlignmentFinding = Location & {
  kind: Category | "tense";
  title: string;
  message: string;
  profileText?: string;
};
export type AlignmentReport = {
  draftVersion: number; profileVersion: number; stage: ResearchProfile["dataStage"]; findings: AlignmentFinding[];
  limited: boolean;
};

const statement = /^\s*(?:(research|primary|secondary|key)\s+)?(objective|hypothesis|variable|term)(?:\s+(\d{1,2}))?\s*[:–—-]\s*(.*\S)\s*$/iu;
const terms = /[\p{L}\p{M}\p{N}]+/gu;
const namedEntry = /^(.{1,120}?)\s*[:=–—]\s*(.+)$/u;
const methodSections = /^(?:methods|analysis-plan|results|synthesis|discussion)$/;
const completedAction = /(?:^|[.!?]\s+)(?:we|i|the (?:study|researchers?|research team))\s+(?:collected|surveyed|interviewed|recruited|enrolled|analysed|analyzed|measured|conducted|found|observed)\b/iu;
const plannedAction = /(?:^|[.!?]\s+)(?:we|i|the (?:study|researchers?|research team))\s+(?:will|plan(?:s)? to|intend(?:s)? to)\s+(?:collect|survey|interview|recruit|enrol[l]?|analys[ez]e|measure|conduct)\b/iu;
const limit = 40;

function words(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("en").match(terms) ?? [];
}

const entryWords = (value: string) => words(statement.exec(value)?.[4] ?? value).join(" ");

function excerpt(text: string, match = 0) {
  const beginning = Math.max(0, match - 40);
  const end = Math.min(text.length, beginning + 260);
  return (beginning ? "…" : "") + text.slice(beginning, end).trim() + (end < text.length ? "…" : "");
}

function location(section: Section | null, paragraph: number, text: string, match = 0): Location {
  return { paragraph, section, excerpt: excerpt(text, match) };
}

export function checkManuscriptAlignment(document: Draft, profile: ResearchProfile, mode: StudyMode): Pick<AlignmentReport, "findings" | "limited"> {
  const canonical = {
    objective: profile.objectives.map(entryWords),
    hypothesis: profile.hypotheses.map(entryWords),
    variable: profile.variables.map(entryWords),
    term: profile.terms.map(entryWords),
  };
  const findings: AlignmentFinding[] = [];
  const firstWording = new Map<string, { text: string; words: string; section: Section | null }>();
  let section: Section | null = null;
  let parent: Section | null = null;
  let paragraph = 0;
  for (const block of document.content) {
    if (block.type === "sectionHeading") {
      section = { id: block.attrs.id, title: block.attrs.title };
      if (block.attrs.level === 1) parent = section;
      continue;
    }
    if (block.type !== "paragraph") continue;
    paragraph++;
    const text = (block.content ?? []).map((node) => node.type === "text" ? node.text : node.type === "hardBreak" ? "\n" : "").join("");
    const lines = text.split("\n");
    let offset = 0;
    for (const line of lines) {
      const match = statement.exec(line);
      if (match) {
        const kind = match[2].toLowerCase() as Category;
        const entry = categories[kind];
        const ordinal = match[3] ? Number(match[3]) : null;
        const value = match[4];
        const normalized = words(value).join(" ");
        const options = canonical[kind];
        const exact = options.includes(normalized);
        const termName = (kind === "term" || kind === "variable") && namedEntry.exec(value)?.[1];
        const namedIndex = termName
          ? profile[entry.field].findIndex((definition) => words(namedEntry.exec(statement.exec(definition)?.[4] ?? definition)?.[1] ?? "").join(" ")
            === words(termName).join(" "))
          : -1;
        const profileIndex = ordinal !== null && (kind === "objective" || kind === "hypothesis")
          ? ordinal - 1 : namedIndex >= 0 ? namedIndex : options.length === 1 && !ordinal ? 0 : -1;
        const expected = profile[entry.field][profileIndex];
        const target = location(section, paragraph, text, offset);
        if (expected && options[profileIndex] !== normalized) {
          findings.push({ ...target, kind, title: entry.label + " wording differs",
            message: "Compare this labelled item with the saved research profile. Check whether the difference changes the meaning.",
            profileText: expected });
        } else if (options.length && !exact && !expected) {
          findings.push({ ...target, kind, title: entry.label + " wording needs review",
            message: "This labelled wording differs from the recorded entries. Check the research profile for the intended wording." });
        }
        if (ordinal !== null && (kind === "objective" || kind === "hypothesis")) {
          const key = kind + ":" + ordinal;
          const first = firstWording.get(key);
          if (!first) firstWording.set(key, { text: value, words: normalized, section });
          else if (first.section?.id !== section?.id && first.words !== normalized && !expected) {
            findings.push({ ...target, kind, title: entry.label + " wording varies across sections",
              message: "Compare with " + (first.section?.title ?? "the opening text") + ". Earlier wording: " + excerpt(first.text) });
          }
        }
      }
      offset += line.length + 1;
      if (findings.length > limit) return { findings: findings.slice(0, limit), limited: true };
    }
    const checksTense = methodSections.test(section?.id ?? "") || methodSections.test(parent?.id ?? "");
    if (checksTense) {
      const future = profile.dataStage === "proposed" || (profile.dataStage === "unknown" && mode === "proposal");
      const finished = profile.dataStage === "collected" || profile.dataStage === "analysed";
      const match = future ? completedAction.exec(text) : finished ? plannedAction.exec(text) : null;
      if (match) findings.push({ ...location(section, paragraph, text, match.index), kind: "tense",
        title: future ? "Methods read as completed" : "Data collection reads as planned",
        message: future ? "Check this wording against the proposed data stage or proposal mode."
          : "Check whether this is a future step or wording left from the proposal." });
    }
    if (findings.length > limit) return { findings: findings.slice(0, limit), limited: true };
  }
  return { findings, limited: false };
}
