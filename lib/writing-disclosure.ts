import { createHash } from "node:crypto";
import type { ProfileRevision } from "./research-profile.ts";
import type { StudyMode } from "./workflow.ts";
import type { PreviewWritingInput, GenerateWritingInput } from "./writing-suggestions.ts";
import { ettaPlans } from "./etta-policy.ts";

// Mask common email addresses in optional context. Never rewrite selected text or evidence.
const contact = /[\p{L}\p{N}._%+\-]{1,128}@[\p{L}\p{N}.\-]{1,253}\.[\p{L}]{2,63}/gu;
const mask = (value: string) => value.replace(contact, "[email removed]");

export function writingDisclosure(project: { id: string; mode: StudyMode }, profile: ProfileRevision,
  selection: { original: string; section: string; sectionId: string | null }, sourceTitles: string[],
  abstract: string | undefined, request: PreviewWritingInput | GenerateWritingInput) {
  const passage = selection.original.trim();
  if (mask(passage) !== passage || (abstract && mask(abstract) !== abstract)) return null;
  const context = request.includeContext ? {
    topic: mask(profile.profile.topic), studyMode: project.mode, dataStage: profile.profile.dataStage,
    section: mask(selection.section), objectives: profile.profile.objectives.slice(0, 3).map(mask),
    terms: profile.profile.terms.slice(0, 6).map(mask),
    documentRules: (profile.profile.citedRules ?? [])
      .filter(({ chapterId }) => chapterId === null || chapterId === selection.sectionId)
      .slice(0, 4).map(({ requirement }) => mask(requirement)),
  } : null;
  const input = { selection: passage, context,
    sourceTitles: request.includeContext ? sourceTitles.slice(0, 8).map(mask) : [], abstract: abstract ?? null };
  // Bind the confirmation to the server's exact outbound snapshot and the requested edit.
  const fingerprint = createHash("sha256").update(JSON.stringify({
    project: project.id, version: request.version, span: request.span, mode: request.mode,
    profile: request.includeContext ? profile.version : null, source: request.abstractSourceId,
    skill: ettaPlans["writing-suggestion"].version, input,
  })).digest("hex");
  return { input, fingerprint };
}

export type WritingDisclosure = NonNullable<ReturnType<typeof writingDisclosure>>;
