import { z } from "zod";

export const methodText = (limit: number) => z.string().trim().max(limit)
  .refine((text) => text.isWellFormed() && !text.includes("\u0000"));

export const sampleFormula = "https://online.stat.psu.edu/stat506/Lesson02";
export const confidenceValues = ["90", "95", "99"] as const;
const quantiles = { 90: 1.644853626951, 95: 1.95996398454, 99: 2.575829303549 } as const;
export const sampleInputsSchema = z.strictObject({
  confidence: z.enum(confidenceValues),
  margin: z.number().min(0.1).max(49.9).nullable(),
  expected: z.number().min(0.1).max(99.9).nullable(),
  population: z.number().int().min(1).max(1_000_000_000).nullable(),
  response: z.number().min(0.1).max(100).nullable(),
});
export type SampleInputs = z.infer<typeof sampleInputsSchema>;
export const defaultSampleInputs: SampleInputs = { confidence: "95", margin: 5, expected: 50, population: null, response: null };
export const samplingPlanSchema = z.strictObject({
  frame: methodText(1000), approach: methodText(1000), eligibility: methodText(1000), size: sampleInputsSchema.nullable(),
});
export type SamplingPlan = z.infer<typeof samplingPlanSchema>;
export const blankSamplingPlan: SamplingPlan = { frame: "", approach: "", eligibility: "", size: null };

export function estimateProportionSample(input: SampleInputs) {
  const parsed = sampleInputsSchema.safeParse(input);
  if (!parsed.success || parsed.data.margin === null || parsed.data.expected === null) return null;
  const { confidence, margin, expected, population, response } = parsed.data;
  const zScore = quantiles[confidence];
  const proportion = expected / 100;
  const tolerance = margin / 100;
  const base = zScore ** 2 * proportion * (1 - proportion) / tolerance ** 2;
  const adjusted = population ? base / (1 + (base - 1) / population) : base;
  const completed = Math.ceil(adjusted);
  const invitations = response === null ? null : Math.ceil(completed / (response / 100));
  return {
    zScore, base, adjusted, completed, invitations,
    exceedsPopulation: population !== null && invitations !== null && invitations > population,
    smallExpectedCounts: Math.min(completed * proportion, completed * (1 - proportion)) < 10,
  };
}

export const instrumentKinds = ["questionnaire", "interview", "observation", "extraction"] as const;
export const instrumentLabels = { questionnaire: "Questionnaire", interview: "Interview guide",
  observation: "Observation checklist", extraction: "Document extraction form" } as const;
export const instrumentNotes = {
  questionnaire: "Write one construct per item. Record the response options and recall period.",
  interview: "Outline the opening, main questions, optional probes, and closing. Use open questions and neutral wording.",
  observation: "Define each observable behaviour and when observers should record it.",
  extraction: "Define the fields, eligible record types, and how to mark information that was not reported.",
} as const;
export const instrumentSchema = z.strictObject({
  id: z.uuid(), title: methodText(180), kind: z.enum(instrumentKinds), items: methodText(3500),
  evidenceSourceId: z.uuid().nullable(), evidenceNote: methodText(1200),
});
export type MethodsInstrument = z.infer<typeof instrumentSchema>;
export const maxInstruments = 6;

export function instrumentStatus(instrument: MethodsInstrument) {
  return instrument.evidenceSourceId && instrument.evidenceNote.trim() ? "Validation evidence recorded" : "Unvalidated draft";
}
