import { z } from "zod";
import { evidenceQuery, type EvidenceResult } from "./workflow.ts";

export const synthesisLimit = 12;
export const synthesisConsent = "evidence-synthesis-v1";
const passageRef = z.strictObject({ text_id: z.uuid(), passage_no: z.number().int().min(1).max(999_999) });
export type PassageRef = z.infer<typeof passageRef>;

export const synthesisInput = z.strictObject({
  action: z.literal("synthesise"),
  consent: z.literal(synthesisConsent),
  query: evidenceQuery,
  passages: z.array(passageRef).min(1).max(synthesisLimit),
}).refine((input) => new Set(input.passages.map(synthesisPassageKey)).size === input.passages.length);

export const synthesisThemes = {
  barriers: "Barriers",
  enablers: "Enablers",
  outcomes: "Outcomes",
  settings: "Differences across settings",
  methods: "Methods and samples",
  limitations: "Limitations",
} as const;

export const synthesisQuestions = {
  population: "What does evidence from other populations show about this theme?",
  settings: "How do the findings compare across other settings?",
  methods: "What do studies using different methods find?",
  time: "What do studies from other time periods report?",
} as const;

export type SynthesisQuote = Pick<EvidenceResult, "source_id" | "text_id" | "passage_no" | "title" | "locator" | "kind">
  & { excerpt: string };
export type SynthesisGroup = {
  theme: keyof typeof synthesisThemes;
  excerpts: SynthesisQuote[];
  followUp: keyof typeof synthesisQuestions | null;
};
export type SynthesisResponse = {
  themes: SynthesisGroup[];
  passagesReviewed: number;
  sourcesReviewed: number;
};

export function synthesisPassageKey(passage: PassageRef) {
  return passage.text_id + ":" + passage.passage_no;
}

export function selectSynthesisPassages<T extends PassageRef & { source_id: string }>(hits: T[]) {
  const seen = new Set<string>();
  const first: T[] = [];
  const rest: T[] = [];
  for (const hit of hits) {
    (seen.has(hit.source_id) ? rest : first).push(hit);
    seen.add(hit.source_id);
  }
  return [...first, ...rest].slice(0, synthesisLimit);
}
