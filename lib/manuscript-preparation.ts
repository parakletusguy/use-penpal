import type { CitationOption } from "./citations.ts";
import type { ProfileRevision, ResearchProfile } from "./research-profile.ts";
import { footnotePlainText, type Draft } from "./workflow.ts";

export const preparationTasks = ["title", "abstract", "conclusion", "defence"] as const;
export type PreparationTask = typeof preparationTasks[number];
export const preparationLabels = { title: "Title", abstract: "Abstract", conclusion: "Conclusion", defence: "Defence practice" } as const;
type Context = Pick<ResearchProfile, "topic" | "objectives" | "methods" | "population" | "dataStage">;
type SavedFinding = { paragraph: number; section: string; sectionId: string; text: string; sourceIds: string[] };
export type PreparationInput = {
  draftVersion: number; profileVersion: number; profile: Context; findings: SavedFinding[];
  moreFindings: boolean; skippedFindings: number; canUseFindings: boolean;
};
export type PreparationItem = { label: string; text: string; finding?: SavedFinding };
export type PreparationResult = { items: PreparationItem[]; missing: string[] };

const findingSectionIds = new Set(["results", "findings", "synthesis"]);
const findingSectionName = /^(?:(?:research|study|thematic|empirical|qualitative|quantitative)\s+)?(?:results|findings)(?:\s+and\s+discussion)?$/iu;
const maxCandidates = 40;
export const maxApprovedFindings = 5;

export function collectPreparationContext(draft: Draft, version: number, revision: ProfileRevision,
  citations: ReadonlyMap<string, CitationOption>): PreparationInput {
  const { topic, objectives, methods, population, dataStage } = revision.profile;
  const canUseFindings = dataStage === "collected" || dataStage === "analysed";
  const findings: SavedFinding[] = [];
  let skippedFindings = 0;
  let paragraph = 0;
  let section: Draft["content"][number] & { type: "sectionHeading" } | undefined;
  let parent: typeof section;
  for (const block of draft.content) {
    if (block.type === "sectionHeading") {
      section = block;
      if (block.attrs.level === 1) parent = block;
      continue;
    }
    if (block.type !== "paragraph") continue;
    paragraph++;
    if (!canUseFindings || !section || ![section, parent].some((heading) => heading &&
      (findingSectionIds.has(heading.attrs.id) || findingSectionName.test(heading.attrs.title)))) continue;
    const nodes = block.content ?? [];
    const sourceIds = [...new Set(nodes.flatMap((node) => node.type === "citation" ? [node.attrs.sourceId] : []))];
    if (!nodes.some((node) => node.type === "text" && node.text.trim())) continue;
    if (sourceIds.some((id) => !citations.has(id))) { skippedFindings++; continue; }
    const text = nodes.map((node) => {
      if (node.type === "text") return node.text;
      if (node.type === "hardBreak") return "\n";
      if (node.type === "footnote") return footnotePlainText(node.attrs.note);
      return citations.get(node.attrs.sourceId)?.inline ?? "";
    }).join("").trim();
    if (text.length > 2000) { skippedFindings++; continue; }
    findings.push({ paragraph, section: section.attrs.title, sectionId: section.attrs.id, text, sourceIds });
    if (findings.length > maxCandidates) break;
  }
  return { draftVersion: version, profileVersion: revision.version, profile: { topic, objectives, methods, population, dataStage },
    findings: findings.slice(0, maxCandidates), moreFindings: findings.length > maxCandidates, skippedFindings, canUseFindings };
}

export function prepareManuscriptText(input: PreparationInput, task: PreparationTask, approvedParagraphs: number[]): PreparationResult | null {
  const selected = new Set(approvedParagraphs);
  const findings = input.findings.filter(({ paragraph }) => selected.has(paragraph));
  const needsFindings = task === "abstract" || task === "conclusion";
  if (selected.size > maxApprovedFindings || selected.size !== findings.length || (selected.size && !input.canUseFindings)
    || (needsFindings && findings.length === 0)) return null;
  const { topic, objectives, methods, population } = input.profile;
  const missing: string[] = [];
  const items: PreparationItem[] = [];
  function add(label: string, text: string) {
    if (text.trim()) items.push({ label, text });
    else missing.push(label);
  }
  if (task === "title") add("Working title", topic);
  if (task === "abstract" || task === "conclusion") add("Objectives", objectives.join("\n"));
  if (task === "abstract") {
    add("Methods", methods);
    if (population.trim()) add("Population or setting", population);
  }
  if (task === "defence") {
    if (objectives.length) add("What question or objective shaped the study?", objectives.join("\n"));
    if (methods.trim()) add("Why was this method suitable for the study?", methods);
    if (population.trim()) add("Which population or setting can your study speak to?", population);
    add("What limits the conclusions you can draw?", "Prepare an answer from the study design, the evidence, and any limitations recorded in the manuscript.");
  }
  for (const finding of findings) items.push({
    label: task === "defence" ? "How does this finding address the research objectives?"
      : task === "conclusion" ? "Finding to discuss in the conclusion" : "Finding", text: finding.text, finding,
  });
  return { items, missing };
}
