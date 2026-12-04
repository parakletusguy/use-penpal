import { z } from "zod";
import type { DraftSection } from "./workflow.ts";

export const dataStages = ["unknown", "proposed", "collected", "analysed"] as const;
export const stageLabels = { unknown: "Unknown", proposed: "Proposed", collected: "Collected", analysed: "Analysed" };
const entries = z.array(z.string().trim().min(1).max(300)).max(16);

export const researchProfileSchema = z.strictObject({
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
  dataStage: z.enum(dataStages),
});
export type ResearchProfile = z.infer<typeof researchProfileSchema>;
export type ProfileField = keyof ResearchProfile;

export const profileLabels: Record<ProfileField, string> = {
  topic: "Topic", problem: "Research problem", questions: "Research questions", objectives: "Objectives",
  hypotheses: "Hypotheses", methods: "Methods", population: "Population or setting", variables: "Variables",
  terms: "Key terms", documentRules: "Document rules", dataStage: "Study data stage",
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

const framing = ["front-matter", "title", "abstract", "keywords", "introduction", "question", "literature", "framework", "theory", "argument"];
const practice = ["methods", "ethics", "reflexivity", "analysis-plan", "timeline", "results", "discussion", "conclusion", "synthesis", "papers"];
const chapterDependencies: Record<ProfileField, string[]> = {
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
  dataStage: practice,
};

export function chaptersToReview(outline: DraftSection["attrs"][], fields: ProfileField[]) {
  if (!fields.length) return [];
  if (fields.includes("documentRules")) return outline;
  const dependencies = new Set(fields.flatMap((field) => chapterDependencies[field]));
  const sections = outline.filter(({ id }) => dependencies.has(id) || id.startsWith("section-") || id.startsWith("import-"));
  return sections.length ? sections : outline;
}
