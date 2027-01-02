import { z } from "zod";

function singleLine(limit: number) {
  return z.string().trim().max(limit).refine(value => value.isWellFormed() && !/[\p{Cc}]/u.test(value));
}

export const projectDetails = z.object({
  degree: singleLine(100),
  discipline: singleLine(100),
  institution: singleLine(160),
  language: singleLine(80),
  targetDate: z.union([z.literal(""), z.iso.date().refine(value => !value.startsWith("0000-"))]),
}).partial();

export type ProjectDetails = z.infer<typeof projectDetails>;
export const emptyDetails = { degree: "", discipline: "", institution: "", language: "", targetDate: "" };
export const projectTopic = singleLine(160).optional();

// Older clients may omit fields. An explicit empty string clears an existing value.
export function savedDetails(fields: ProjectDetails, previous?: ProjectDetails) {
  const details: ProjectDetails = {};
  for (const key of Object.keys(emptyDetails) as (keyof ProjectDetails)[]) {
    const value = fields[key] ?? previous?.[key];
    if (value || previous?.[key] !== undefined) details[key] = value ?? "";
  }
  return details;
}
