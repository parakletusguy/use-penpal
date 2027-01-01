import { z } from "zod";
import { projectDetails, projectTopic } from "./project-details.ts";
import { manuscriptTableBlock } from "./manuscript-table.ts";
import { openAlexCountries } from "./openalex-countries.ts";
import { outlineTemplates, templatesFor, withPathwayOutline } from "./outline.ts";

export const pathways = [
  { id: "undergraduate", label: "Undergraduate project", heading: "Measuring the research topic" },
  { id: "masters", label: "Master’s thesis", heading: "Review of relevant literature" },
  { id: "doctoral", label: "Doctoral dissertation", heading: "Background and theoretical context" },
  { id: "paper", label: "Research paper", heading: "Background" },
] as const;

export const pathwayIds = ["undergraduate", "masters", "doctoral", "paper"] as const;
export const modes = ["proposal", "completed"] as const;
export const consentVersion = "research-discovery-v1";
export const workIdSchema = z.string().regex(/^W[1-9]\d{0,18}$/);
export const projectIdSchema = z.uuid();

export const citationStyles = ["apa", "harvard1"] as const;
export const citationStyleSchema = z.enum(citationStyles);
export type CitationStyle = z.infer<typeof citationStyleSchema>;
export const defaultCitationStyle: CitationStyle = "apa";
export const citationStyleLabels: Record<CitationStyle, string> = {
  apa: "APA 7",
  harvard1: "Harvard (Cite Them Right, 12th ed.)",
};

export const projectInput = z.object({
  ...projectDetails.shape, topic: projectTopic,
  id: projectIdSchema,
  title: z.string().trim().min(3).max(140),
  pathway: z.enum(pathwayIds),
  mode: z.enum(modes),
  citation_style: citationStyleSchema.default(defaultCitationStyle),
  template: z.enum(outlineTemplates).optional(),
  consent: z.literal("on"),
}).refine(({ pathway, template }) => !template || templatesFor(pathway).some(({ id }) => id === template));

export const discoverySubjects = [
  ["4", "Health Sciences"], ["1", "Life Sciences"], ["3", "Physical Sciences"], ["2", "Social Sciences"],
] as const;
const affiliationCountryCodes = new Set(openAlexCountries.map(([code]) => code));

export const searchInput = z.object({
  action: z.literal("search"),
  query: z.string().trim().min(2).max(220),
  year: z.enum(["all", "2020", "2015", "2010"]),
  access: z.enum(["all", "abstract", "metadata"]),
  publication: z.enum(["all", "article", "book", "report"]),
  subject: z.enum(discoverySubjects.map(([id]) => id)).optional(),
  affiliationCountry: z.string().regex(/^[A-Za-z]{2}$/).toUpperCase()
    .refine((code) => affiliationCountryCodes.has(code)).optional(),
  includeCrossref: z.boolean().optional(),
});

const reviewedSourceIds = z.array(z.uuid()).max(100).optional();
export const sourceInput = z.object({ action: z.literal("save"), workId: workIdSchema, keepSeparateFrom: reviewedSourceIds });
export const doiSourceInput = z.object({
  action: z.literal("save-doi"), doi: z.string().trim().min(1).max(430), keepSeparateFrom: reviewedSourceIds,
});
export const manualSourceTypes = [
  { id: "article-journal", label: "Journal article" },
  { id: "book", label: "Book" },
  { id: "report", label: "Report" },
  { id: "document", label: "Other" },
] as const;

const webLink = z.string().trim().max(2000).transform((value, context) => {
  const link = /^https?:\/\//i.test(value) && URL.parse(value);
  if (!link || !link.hostname || link.username || link.password || /\p{Cc}/u.test(value)
    || link.href.length > 2000) {
    context.addIssue({ code: "custom", message: "Enter a complete HTTP or HTTPS link without credentials." });
    return z.NEVER;
  }
  return link.href;
});

export const manualSourceInput = z.strictObject({
  action: z.literal("save-manual"),
  title: z.string().trim().min(1).max(600),
  authors: z.array(z.string().trim().min(1).max(200)).max(50),
  manualType: z.enum(manualSourceTypes.map((type) => type.id)),
  year: z.number().int().min(1000).max(2200).nullable(),
  publication: z.string().trim().min(1).max(300).nullable(),
  keepSeparateFrom: reviewedSourceIds,
  url: webLink.nullable(),
});

export type ManualSourceInput = z.infer<typeof manualSourceInput>;

export const sourceTextLimit = 100_000;
export const sourceTextFileByteLimit = sourceTextLimit * 4 + 3;
export const sourceTextRights = {
  owner: "I own the rights",
  licence: "Open licence",
  permission: "Permission from the rights holder",
} as const;
export const sourceTextAttestation = "source-text-v1";
export const sourceTextInput = z.strictObject({
  id: z.uuid(),
  kind: z.enum(["excerpt", "full-text"]),
  locator: z.string().trim().min(1).max(200),
  body: z.string().transform((value) => value.replace(/\r\n?/g, "\n").trim()).pipe(
    z.string().min(1, "Enter source text.").max(sourceTextLimit)
      .refine((value) => value.isWellFormed() && !/\p{Cc}/u.test(value.replace(/[\n\t]/g, "")), "Use plain text."),
  ),
  origin: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("pasted") }),
    z.strictObject({
      kind: z.literal("text-file"),
      fileName: z.string().trim().min(5).max(255)
        .refine((value) => /^[^/\\]+\.txt$/i.test(value) && !/\p{Cc}/u.test(value), "Choose a plain-text .txt file."),
    }),
  ]),
  originUrl: webLink.nullable(),
  rightsBasis: z.enum(["owner", "licence", "permission"]),
  rightsNote: z.string().trim().min(1).max(400).nullable(),
  attestation: z.literal(sourceTextAttestation, "Confirm that you have permission to store this text."),
}).refine((value) => value.rightsBasis === "owner" || value.rightsNote !== null, {
  path: ["rightsNote"], message: "Record the licence or permission.",
});
export type SourceTextInput = z.infer<typeof sourceTextInput>;
export type SourceTextSummary = {
  id: string;
  kind: SourceTextInput["kind"];
  locator: string;
  origin: SourceTextInput["origin"]["kind"];
  file_name: string | null;
  origin_url: string | null;
  rights_basis: SourceTextInput["rightsBasis"];
  rights_note: string | null;
  created_at: string;
};

export const evidenceQuery = z.string().trim().min(2).max(220);
export const evidenceSearchInput = z.object({ query: evidenceQuery, includeMeaning: z.boolean().optional() });
export const evidencePassageNumber = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number);
export type EvidencePassage = { text_id: string; passage_no: number; body: string };
export type EvidenceResult = EvidencePassage & {
  source_id: string;
  title: string;
  locator: string;
  kind: SourceTextSummary["kind"];
};
export type EvidenceHit = EvidenceResult & { match: "keyword" | "meaning" | "both" };
export type MeaningCoverage = "off" | "complete" | "partial" | "unavailable" | "limited";

const marks = z.array(z.strictObject({ type: z.enum(["bold", "italic"]) })).max(2);
export const footnoteText = z.string().trim().min(1).max(1000).refine(value =>
  value.isWellFormed() && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uFFFC\uFFFE\uFFFF]/u.test(value));

export function footnotePlainText(note: string) {
  return " [Footnote · " + note + "]";
}

const inlineNode = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("footnote"), attrs: z.strictObject({ note: footnoteText }) }),
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(25_000), marks: marks.optional() }),
  z.strictObject({ type: z.literal("hardBreak"), marks: marks.optional() }),
  z.strictObject({ type: z.literal("citation"), attrs: z.strictObject({ sourceId: z.uuid() }) }),
]);
const paragraph = z.strictObject({
  attrs: z.strictObject({ listKind: z.enum(["bullet", "number"]).nullable() }).optional(),
  type: z.literal("paragraph"), content: z.array(inlineNode).min(1).max(500).optional(),
});
const draftSection = z.strictObject({
  type: z.literal("sectionHeading"),
  attrs: z.strictObject({ id: z.string().regex(/^[a-z][a-z0-9-]{0,71}$/), title: z.string().trim().min(1).max(120),
    level: z.union([z.literal(1), z.literal(2)]) }),
});
export const draftSchema = z.strictObject({
  type: z.literal("doc"),
  content: z.array(z.discriminatedUnion("type", [paragraph, draftSection, manuscriptTableBlock])).min(1).max(375),
}).refine(({ content }) => {
  const ids = new Set<string>();
  let paragraphs = 0;
  let hasChapter = false;
  for (const block of content) {
    if (block.type === "paragraph") { paragraphs++; continue; }
    if (block.type === "manuscriptTable") continue;
    if (ids.has(block.attrs.id) || (block.attrs.level === 2 && !hasChapter)) return false;
    ids.add(block.attrs.id);
    hasChapter = true;
  }
  return paragraphs <= 300 && ids.size <= 75;
}).transform(document => {
  // Tiptap emits defaults for ordinary paragraphs. Keep their saved shape unchanged.
  for (const block of document.content) {
    if (block.type === "paragraph" && block.attrs?.listKind === null) delete block.attrs;
  }
  return document;
});
// A newer editor may have written nodes this build cannot preserve. Check the
// stored shape before expanding legacy outlines or letting the editor save.
export function editableDraft(document: unknown, pathway: StudyPathway, mode: StudyMode): Draft | null {
  const parsed = draftSchema.safeParse(document);
  if (!parsed.success) return null;
  const expanded = withPathwayOutline(parsed.data, pathway, mode);
  if (expanded === parsed.data) return parsed.data;
  const result = draftSchema.safeParse(expanded);
  return result.success ? result.data : null;
}

export const draftVersionSchema = z.number().int().nonnegative().max(2_000_000_000);
export const draftInput = z.object({
  version: draftVersionSchema,
  document: draftSchema,
  citationStyle: citationStyleSchema.optional(),
  operationId: z.uuid().optional(),
  origin: z.enum(["manual", "autosave"]).optional(),
});

export type StudyPathway = (typeof pathwayIds)[number];
export type StudyMode = (typeof modes)[number];
export type Draft = z.infer<typeof draftSchema>;
export type DraftSection = z.infer<typeof draftSection>;
export type SearchInput = z.infer<typeof searchInput>;

export function hasOpenAlexOnlyFilters(input: SearchInput) {
  return Boolean(input.subject || input.affiliationCountry);
}

export function searchesCrossref(input: SearchInput) {
  return Boolean(input.includeCrossref) && input.access !== "abstract" && !hasOpenAlexOnlyFilters(input);
}

export type DiscoveryCoverage = {
  openalex: "searched" | "unavailable";
  crossref: "searched" | "unavailable" | "not-selected" | "abstract-filter";
};

export const blankDraft: Draft = { type: "doc", content: [{ type: "paragraph" }] };

export function draftParagraphs(document: Draft) {
  return document.content.filter((block) => block.type === "paragraph");
}

export function citedSourceIds(document: Draft) {
  const ids = new Set<string>();
  for (const block of draftParagraphs(document)) {
    for (const node of block.content ?? []) {
      if (node.type === "citation") ids.add(node.attrs.sourceId);
    }
  }
  return [...ids];
}

type BibliographicMetadata = {
  title: string;
  authors: string[];
  year: number | null;
  publication: string | null;
  url: string | null;
  retrievedAt: string;
};

export type DiscoveryRecord = BibliographicMetadata & {
  workId: string | null;
  incompleteAuthors?: boolean;
  openAlexPages?: { doi: string; volume: string; issue: string; first: string; last: string };
  provider?: "crossref" | "manual";
  manualType?: ManualSourceInput["manualType"];
  doi: string | null;
  abstract: string | null;
  crossrefMatch?: BibliographicMetadata;
  publicationStatus?: import("./publication-status.ts").PublicationStatus;
};

export type ReferenceRecord = {
  type: string;
  title: string;
  DOI: string;
  author: Array<{ family?: string; given?: string; suffix?: string; literal?: string }>;
  issued: { "date-parts": [[number]] };
  "container-title"?: string;
  publisher?: string;
  volume?: string;
  issue?: string;
  page?: string;
  number?: string;
};

export type Verification = "verified" | "conflict" | "unresolved" | "unavailable";

export type SavedSource = DiscoveryRecord & {
  id: string;
  verification: Verification;
  verifiedAt: string | null;
  reference: ReferenceRecord | null;
};

export type SourceComparison = Pick<DiscoveryRecord, "title" | "authors" | "year" | "publication" | "doi">;
export type DuplicateReview = { incoming: SourceComparison; candidates: Array<SourceComparison & { id: string }> };
export type SourceSaveResponse = { source: SavedSource } | { duplicateReview: DuplicateReview };

export type Project = {
  id: string;
  title: string;
  pathway: StudyPathway;
  mode: StudyMode;
  citation_style: CitationStyle;
  draft: Draft;
  draft_version: number;
  updated_at: string;
};

export const verificationLabels: Record<Verification, string> = {
  verified: "Metadata verified",
  conflict: "Metadata conflict",
  unresolved: "Metadata unresolved",
  unavailable: "Verification unavailable",
};

export const projectPath = (id: string, view?: "literature" | "write" | "profile" | "search" | "notes" | "methods" | "data" | "review") =>
  `/app/projects/${id}${view ? `?view=${view}` : ""}`;

export const citationDraftPath = (projectId: string, sourceId: string) =>
  `${projectPath(projectId, "write")}&source=${encodeURIComponent(sourceId)}`;

export const sourcePath = (projectId: string, sourceId: string) =>
  `${projectPath(projectId, "literature")}&source=${sourceId}`;

export const projectNotePath = (projectId: string, noteId?: string) =>
  projectPath(projectId, "notes") + (noteId ? "&note=" + encodeURIComponent(noteId) : "");

export const passagePath = (projectId: string, passage: Pick<EvidenceResult, "source_id" | "text_id" | "passage_no">) =>
  `${sourcePath(projectId, passage.source_id)}&text=${passage.text_id}&passage=${passage.passage_no}`;
