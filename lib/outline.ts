import type { Draft, DraftSection, StudyMode, StudyPathway } from "./workflow.ts";

export const outlineTemplates = ["guided", "thesis", "monograph", "article-based", "imrad", "qualitative", "theoretical"] as const;
export type OutlineTemplate = typeof outlineTemplates[number];

const labels: Record<OutlineTemplate, string> = {
  guided: "Guided project", thesis: "Thesis", monograph: "Monograph", "article-based": "Article-based dissertation",
  imrad: "IMRaD", qualitative: "Qualitative paper", theoretical: "Theoretical paper",
};
const pathwayTemplates: Record<StudyPathway, OutlineTemplate[]> = {
  undergraduate: ["guided"], masters: ["thesis"], doctoral: ["monograph", "article-based"],
  paper: ["imrad", "qualitative", "theoretical"],
};

export function templatesFor(pathway: StudyPathway) {
  return pathwayTemplates[pathway].map((id) => ({ id, label: labels[id] }));
}

const section = (id: string, title: string, level: 1 | 2 = 1): DraftSection =>
  ({ type: "sectionHeading", attrs: { id, title, level } });

export function pathwayOutline(pathway: StudyPathway, mode: StudyMode, selected?: OutlineTemplate) {
  const options = pathwayTemplates[pathway];
  const variant = selected && options.includes(selected) ? selected : options[0];
  const proposed = mode === "proposal";
  const introduction = section("introduction", "Introduction");
  const literature = section("literature", "Literature review");
  const methods = section("methods", proposed ? "Planned methodology" : "Methodology");
  const findings = proposed ? [section("analysis-plan", "Analysis plan"), section("timeline", "Timeline")]
    : [section("results", "Results"), section("discussion", "Discussion")];
  const references = section("references", "References");
  const appendices = section("appendices", "Appendices");
  const front = section("front-matter", "Front matter");
  const abstract = section("abstract", "Abstract", 2);
  const conclusion = section("conclusion", "Conclusion");

  switch (variant) {
    case "guided":
      return [front, introduction, section("question", "Research question", 2), literature, methods, ...findings,
        ...(!proposed ? [section("conclusion", "Conclusion and recommendations")] : []), references, appendices];
    case "thesis":
      return [front, abstract, introduction, literature, section("framework", "Conceptual framework", 2),
        section("methods", proposed ? "Planned research design" : "Research design"),
        section("ethics", "Ethics and limitations", 2), ...findings, ...(!proposed ? [conclusion] : []), references, appendices];
    case "monograph":
      return [front, abstract, section("introduction", "Research problem and contribution"), literature,
        section("theory", "Theoretical framework", 2), methods, ...findings,
        ...(!proposed ? [section("conclusion", "Original contribution and conclusion")] : []), references, appendices];
    case "article-based":
      return [front, abstract, section("introduction", "Integrative introduction"), literature, methods,
        section("papers", proposed ? "Planned articles" : "Articles"),
        section("article-one", "Article 1", 2), section("article-two", "Article 2", 2),
        section("synthesis", proposed ? "Planned synthesis" : "Integrative discussion"), references, appendices];
    case "qualitative":
    case "theoretical":
    case "imrad": {
      const paperFront = [section("title", "Title and author information"), abstract, section("keywords", "Keywords", 2)];
      const framework = variant === "theoretical" ? [section("theory", "Conceptual framework"), section("argument", "Argument")]
        : [section("methods", proposed ? "Planned methods" : "Methods"),
          ...(variant === "qualitative" ? [section("reflexivity", "Reflexivity and context", 2)] : []),
          ...(proposed ? [section("analysis-plan", "Analysis plan")]
            : [section("results", variant === "qualitative" ? "Findings" : "Results")])];
      return [...paperFront, introduction, section("literature", variant === "imrad" ? "Background" : "Literature and context", 2),
        ...framework, ...(!proposed ? [section("discussion", "Discussion")] : []), section("declarations", "Declarations"), references];
    }
  }
}

export function startManuscript(pathway: StudyPathway, mode: StudyMode, template?: OutlineTemplate): Draft {
  return { type: "doc", content: pathwayOutline(pathway, mode, template).flatMap((heading) => [heading, { type: "paragraph" }]) };
}

export function outlineOf(document: Draft) {
  return document.content.flatMap((block) => block.type === "sectionHeading" ? [block.attrs] : []);
}

export function withPathwayOutline(document: Draft, pathway: StudyPathway, mode: StudyMode): Draft {
  if (outlineOf(document).length) return document;
  // The paragraphs stay in the same order and keep their existing claim offsets.
  return { type: "doc", content: pathwayOutline(pathway, mode).flatMap((heading) =>
    heading.attrs.id === "literature" ? [heading, ...document.content] : [heading]) };
}

function sectionRanges(document: Draft) {
  const headings = document.content.flatMap((block, start) => block.type === "sectionHeading" ? [{ ...block.attrs, start }] : []);
  let parent: string | null = null;
  return headings.map((heading, index) => {
    if (heading.level === 1) parent = heading.id;
    const siblings = headings.slice(index + 1);
    const boundary = siblings.find((next) => next.level <= heading.level)?.start ?? document.content.length;
    return { ...heading, parent: heading.level === 1 ? null : parent, end: boundary };
  });
}

export type OutlineChange =
  | { action: "rename"; id: string; title: string }
  | { action: "move"; id: string; direction: -1 | 1 }
  | { action: "add"; id: string; title: string; parent?: string };

export function reviseOutline(document: Draft, change: OutlineChange): Draft {
  const ranges = sectionRanges(document);
  const selected = ranges.find(({ id }) => id === change.id);
  const content = [...document.content];
  if (change.action === "add") {
    const parent = ranges.find(({ id, level }) => id === change.parent && level === 1);
    if (change.parent !== undefined && !parent) return document;
    content.splice(parent?.end ?? content.length, 0, section(change.id, change.title, parent ? 2 : 1));
  } else if (selected && change.action === "rename") {
    content[selected.start] = section(change.id, change.title, selected.level);
  } else if (selected && change.action === "move") {
    const siblings = ranges.filter(({ parent }) => parent === selected.parent);
    const other = siblings[siblings.indexOf(selected) + change.direction];
    if (!other) return document;
    const [first, second] = change.direction < 0 ? [other, selected] : [selected, other];
    content.splice(first.start, second.end - first.start,
      ...document.content.slice(second.start, second.end), ...document.content.slice(first.start, first.end));
  } else return document;
  return { ...document, content };
}

export function sectionControls(document: Draft, selectedId: string) {
  const ranges = sectionRanges(document);
  const selected = ranges.find(({ id }) => id === selectedId);
  if (!selected) return null;
  const siblings = ranges.filter(({ parent }) => parent === selected.parent);
  const index = siblings.indexOf(selected);
  return { parent: selected.parent ?? selected.id, up: index > 0, down: index < siblings.length - 1 };
}
