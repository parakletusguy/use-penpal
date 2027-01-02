import { z } from "zod";
import { evidenceQuery, projectIdSchema } from "./workflow.ts";

export const matrixFields = ["aims", "context", "methods", "sample", "findings", "limitations", "relevance"] as const;
export type MatrixField = (typeof matrixFields)[number];
export const matrixLabels: Record<MatrixField, string> = {
  aims: "Aims", context: "Context", methods: "Methods", sample: "Sample",
  findings: "Findings", limitations: "Limitations", relevance: "Relevance",
};
export const matrixStatuses = ["not-reviewed", "not-reported", "recorded"] as const;
export type MatrixStatus = (typeof matrixStatuses)[number];
export const matrixStatusLabels: Record<MatrixStatus, string> = {
  "not-reviewed": "Not reviewed", "not-reported": "Not reported", recorded: "Record detail",
};
export const matrixExtractionConsent = "matrix-openai-v1";
export const matrixExtractionLimit = 16;
export type MatrixSuggestion = {
  excerpt: string;
  text_id: string;
  passage_no: number;
  locator: string;
  kind: "excerpt" | "full-text";
};
export type MatrixSuggestionResponse = { suggestion: MatrixSuggestion | null; passagesReviewed: number };

const passage = z.strictObject({ text_id: z.uuid(), passage_no: z.number().int().min(1).max(999999) });
const fieldInput = z.strictObject({
  action: z.literal("save-field"),
  sourceId: z.uuid(),
  field: z.enum(matrixFields),
  status: z.enum(matrixStatuses),
  detail: z.string().trim().min(1).max(1200).refine((value) => value.isWellFormed() && !value.includes("\u0000")).nullable(),
  passage: passage.nullable(),
  version: z.number().int().min(0).max(2_000_000_000),
});
export type MatrixEdit = z.infer<typeof fieldInput>;
export type MatrixEntry = {
  source_id: string;
  field: MatrixField;
  status: MatrixStatus;
  detail: string | null;
  text_id: string | null;
  passage_no: number | null;
  locator: string | null;
  version: number;
};

export const matrixRequest = z.discriminatedUnion("action", [
  fieldInput,
  z.strictObject({ action: z.literal("find-passage"), sourceId: projectIdSchema, query: evidenceQuery }),
  z.strictObject({
    action: z.literal("suggest-field"), sourceId: projectIdSchema, field: z.enum(matrixFields),
    consent: z.literal(matrixExtractionConsent),
  }),
]).refine((input) => input.action !== "save-field" ||
  (input.status === "recorded" ? input.detail !== null : input.detail === null && input.passage === null));
