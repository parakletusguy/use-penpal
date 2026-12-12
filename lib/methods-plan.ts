import { z } from "zod";
import type { ResearchProfile } from "./research-profile.ts";
import { draftVersionSchema } from "./workflow.ts";
import { methodsEthicsSchema } from "./methods-ethics.ts";
import { instrumentSchema, maxInstruments, methodText, samplingPlanSchema } from "./methods-planning.ts";
import { methodsQualitativeSchema } from "./methods-qualitative.ts";

export const studyDesigns = ["quantitative", "qualitative", "mixed", "desk"] as const;
export type StudyDesign = typeof studyDesigns[number];
export const designOptions: Record<StudyDesign, { title: string; fit: string; tradeoff: string }> = {
  quantitative: { title: "Quantitative", fit: "Estimate quantities, compare groups, or examine relationships using measured variables.",
    tradeoff: "Document how variables are measured, how the sample was selected, and which assumptions the analysis depends on." },
  qualitative: { title: "Qualitative", fit: "Examine experiences, practices, and context through interviews, observation, or documents.",
    tradeoff: "Explain sample selection, researcher interpretation, and how you will keep a record of coding decisions." },
  mixed: { title: "Mixed methods", fit: "Combine numerical and qualitative evidence when both address the research question.",
    tradeoff: "Plan where the strands come together, what each contributes, and how you will handle disagreement." },
  desk: { title: "Desk research", fit: "Answer the question using existing documents, published studies, or datasets.",
    tradeoff: "Define how you will find and select records and assess their coverage, quality, and permissions." },
};

const mappingSchema = z.strictObject({
  objective: methodText(300).min(1), question: methodText(300), hypothesis: methodText(300),
  variable: methodText(300), method: methodText(500), evidence: methodText(500), analysis: methodText(500),
  operationalDefinition: methodText(600).optional(),
});
const planSchema = z.strictObject({
  design: z.enum(studyDesigns).nullable(),
  rationale: methodText(1500),
  rows: z.array(mappingSchema).max(32).refine((rows) => new Set(rows.map(({ objective }) => objective)).size === rows.length),
  sampling: samplingPlanSchema.optional(),
  instruments: z.array(instrumentSchema).max(maxInstruments)
    .refine((items) => new Set(items.map(({ id }) => id)).size === items.length).optional(),
  ethics: methodsEthicsSchema.optional(),
  qualitative: methodsQualitativeSchema.optional(),
});
export const methodsInput = z.strictObject({
  version: draftVersionSchema, profileVersion: draftVersionSchema, operationId: z.uuid(),
  confirm: z.boolean(), plan: planSchema,
});

export type MethodsInput = z.infer<typeof methodsInput>;
export type MethodsPlan = z.infer<typeof planSchema>;
export type ObjectiveMapping = z.infer<typeof mappingSchema>;
export type MethodsProfile = Pick<ResearchProfile, "objectives" | "questions" | "hypotheses" | "variables">;
export type MethodsRevision = {
  version: number; profile_version: number; confirmed_at: string | null; created_at: string; plan: MethodsPlan;
};
export type MethodsWorkspace = { profile: MethodsProfile; profileVersion: number; revision: MethodsRevision | null };

export const blankMapping = (objective: string): ObjectiveMapping =>
  ({ objective, question: "", hypothesis: "", variable: "", method: "", evidence: "", analysis: "" });

export function updateObjectives(plan: MethodsPlan, objectives: string[]) {
  const saved = new Map(plan.rows.map((row) => [row.objective, row]));
  return { ...plan, rows: [...new Set(objectives)].map((objective) => saved.get(objective) ?? blankMapping(objective)) };
}

export function mappingIssues(row: ObjectiveMapping, design: StudyDesign | null, profile: MethodsProfile) {
  const issues: string[] = [];
  if (!profile.objectives.includes(row.objective)) issues.push("Objective changed in the research profile.");
  if (!row.question) issues.push("Choose a research question.");
  else if (!profile.questions.includes(row.question)) issues.push("Research question changed in the profile.");
  if (row.hypothesis && !profile.hypotheses.includes(row.hypothesis)) issues.push("Hypothesis changed in the profile.");
  if (row.variable && !profile.variables.includes(row.variable)) issues.push("Variable changed in the profile.");
  if (!row.variable && (design === "quantitative" || design === "mixed")) issues.push("Choose a measured variable.");
  if (!row.method.trim()) issues.push("Describe the method.");
  if (!row.evidence.trim()) issues.push("Describe the evidence you will use.");
  if (!row.analysis.trim()) issues.push("Describe how you will analyse it.");
  return issues;
}

export function planIssues(plan: MethodsPlan, profile: MethodsProfile) {
  const issues: string[] = [];
  if (!plan.design) issues.push("Choose a study design.");
  if (!plan.rationale.trim()) issues.push("Explain why the design fits your study.");
  if (!profile.objectives.length) issues.push("Add at least one objective to the research profile.");
  if (profile.objectives.some((objective) => !plan.rows.some((row) => row.objective === objective))) {
    issues.push("Add mappings for the objectives missing from this plan.");
  }
  if (plan.rows.some((row) => mappingIssues(row, plan.design, profile).length > 0)) issues.push("Review the flagged objective mappings.");
  if (plan.instruments?.some((instrument) => !instrument.title.trim() || !instrument.items.trim())) {
    issues.push("Add a title and questions or items for each instrument in the plan.");
  }
  if (plan.instruments?.some((instrument) => instrument.evidenceSourceId && !instrument.evidenceNote.trim())) {
    issues.push("Explain what each linked source reports about the instrument.");
  }
  if (plan.sampling?.size && (plan.sampling.size.margin === null || plan.sampling.size.expected === null)) {
    issues.push("Complete or remove the sample-size calculation.");
  }
  if (plan.qualitative?.codes.some((code) => code.state === "kept" && (!code.label.trim() || !code.definition.trim()))) {
    issues.push("Give each code you keep a label and definition.");
  }
  if (plan.qualitative?.protocol.searches.some(({ database, expression }) => !database.trim() || !expression.trim())) {
    issues.push("Record a database and search expression for each protocol search.");
  }
  return issues;
}
