import { z } from "zod";
import { emptyDetails, projectDetails, savedDetails } from "./project-details.ts";
import type { DraftSection } from "./workflow.ts";

export const dataStages = ["unknown", "proposed", "collected", "analysed"] as const;
export const stageLabels = { unknown: "Unknown", proposed: "Proposed", collected: "Collected", analysed: "Analysed" };
const entries = z.array(z.string().trim().min(1).max(300)).max(16);
export const citedRule = z.strictObject({
  id: z.uuid(), sourceId: z.uuid(), requirement: z.string().trim().min(1).max(500),
  locator: z.string().trim().min(1).max(180), chapterId: z.string().regex(/^[a-z][a-z0-9-]{0,71}$/).nullable(),
});
export type CitedRule = z.infer<typeof citedRule>;
export const citedRuleLimit = 20;

export const researchProfileSchema = z.strictObject({
  ...projectDetails.shape,
  topic: z.string().trim().max(160),
  problem: z.string().trim().max(2400),
  questions: entries,
  objectives: entries,
  hypotheses: entries,
  methods: z.string().trim().max(3000),
  population: z.string().trim().max(1500),
  variables: entries,
  terms: entries,
  documentRules: z.string().trim().max(3000),
  citedRules: z.array(citedRule).max(citedRuleLimit)
    .refine((rules) => new Set(rules.map(({ id }) => id)).size === rules.length).optional(),
  dataStage: z.enum(dataStages),
});
export type ResearchProfile = z.infer<typeof researchProfileSchema>;
export type ProfileField = keyof ResearchProfile;

export const profileLabels: Record<ProfileField, string> = {
  degree: "Degree", discipline: "Discipline", institution: "Institution", language: "Writing language", targetDate: "Target date",
  topic: "Topic", problem: "Research problem", questions: "Research questions", objectives: "Objectives",
  hypotheses: "Hypotheses", methods: "Methods", population: "Population or setting", variables: "Variables",
  terms: "Key terms", documentRules: "Document rules", citedRules: "Cited rules", dataStage: "Study data stage",
};

export const reviewAreas = ["manuscript", "citations", "analysis"] as const;
export type ReviewArea = typeof reviewAreas[number];
export const reviewLabels: Record<ReviewArea, string> = {
  manuscript: "Manuscript sections", citations: "Citations and claims", analysis: "Analysis plan",
};

export type ProfileRevisionSummary = { version: number; changed_fields: ProfileField[]; created_at: string };
export type ProfileRevision = ProfileRevisionSummary & { profile: ResearchProfile };
export type ProfileReview = {
  area: ReviewArea; changed_version: number; changed_fields: ProfileField[];
  reviewed_version: number | null; reviewed_at: string | null;
};

export function startingProfile(topic: string): ResearchProfile {
  return { topic, problem: "", questions: [], objectives: [], hypotheses: [], methods: "",
    population: "", variables: [], terms: [], documentRules: "", dataStage: "unknown" };
}

export function pendingProfileReviews(reviews: ProfileReview[]) {
  return reviews.filter(({ reviewed_version, changed_version }) => reviewed_version !== changed_version);
}

export function profileWithCitedRules(profile: ResearchProfile, previous?: ResearchProfile): ResearchProfile {
  const { citedRules, ...fields } = profile;
  const details = savedDetails(fields, previous);
  for (const key of Object.keys(emptyDetails) as (keyof typeof emptyDetails)[]) delete fields[key];
  Object.assign(fields, details);
  const rules = citedRules ?? previous?.citedRules;
  return rules?.length || previous?.citedRules ? { ...fields, citedRules: rules ?? [] } : fields;
}

const framing = ["front-matter", "title", "abstract", "keywords", "introduction", "question", "literature", "framework", "theory", "argument"];
const practice = ["methods", "ethics", "reflexivity", "analysis-plan", "timeline", "results", "discussion", "conclusion", "synthesis", "papers"];
const chapterDependencies: Record<ProfileField, string[]> = {
  degree: ["front-matter", "title"], institution: ["front-matter", "title"], discipline: framing,
  language: [...framing, ...practice], targetDate: ["timeline", "front-matter"],
  topic: [...framing, ...practice],
  problem: framing,
  questions: [...framing, ...practice],
  objectives: [...framing, ...practice],
  hypotheses: ["framework", "theory", ...practice],
  methods: practice,
  population: ["introduction", "literature", ...practice],
  variables: ["framework", "theory", ...practice],
  terms: [...framing, ...practice],
  documentRules: [],
  citedRules: [],
  dataStage: practice,
};

export function chaptersToReview(outline: DraftSection["attrs"][], fields: ProfileField[]) {
  if (!fields.length) return [];
  if (fields.includes("documentRules") || fields.includes("citedRules")) return outline;
  const dependencies = new Set(fields.flatMap((field) => chapterDependencies[field]));
  const sections = outline.filter(({ id }) => dependencies.has(id) || id.startsWith("section-") || id.startsWith("import-"));
  return sections.length ? sections : outline;
}
