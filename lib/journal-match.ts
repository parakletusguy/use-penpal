import { z } from "zod";
import { draftVersionSchema, type Draft } from "./workflow.ts";

export const journalProviders = ["doaj", "openalex", "crossref"] as const;
export type JournalProvider = typeof journalProviders[number];
export const journalProviderNames = { doaj: "DOAJ", openalex: "OpenAlex", crossref: "Crossref" };
export const manuscriptTypes = { research: "Original research", review: "Review article", theoretical: "Theoretical or conceptual article" } as const;
type ManuscriptType = keyof typeof manuscriptTypes;

export const journalSearchInput = z.strictObject({
  version: draftVersionSchema,
  keywords: z.string().trim().min(2).max(180).refine((input) => input.isWellFormed() && !/\p{Cc}/u.test(input)),
  articleType: z.enum(["research", "review", "theoretical"]),
  access: z.enum(["any", "open"]),
  fees: z.enum(["any", "none"]),
  indexing: z.enum(["any", "doaj", "openalex"]),
});
export type JournalSearchInput = z.infer<typeof journalSearchInput>;
export type JournalContext = { title: string; abstract: string; topic: string };
export type JournalEvidence = { provider: JournalProvider; url: string; retrievedAt: string };
export type Sourced<T> = { value: T; evidence: JournalEvidence; publisherUrl?: string };
type PublicationFees = {
  apc: boolean | null; otherCharges: boolean | null; prices: Array<{ amount: number; currency: string }>;
  otherChargesUrl?: string; additionalPolicies?: string[]; maximumNeedsReview?: boolean; conflict?: boolean;
};
type ArticleExample = { title: string; doi?: string; year: number; type: ManuscriptType | null; evidence: JournalEvidence };
export type JournalRecord = {
  id: string; title: string; issns: string[]; identity: JournalEvidence; publisher?: string; website?: string;
  scope?: Sourced<string[]>; access?: Sourced<"open" | "mixed-or-subscription">; fees?: Sourced<PublicationFees>;
  licences?: Sourced<string[]>; editorial?: Sourced<string[]>; instructions?: Sourced<string>;
  indexing: Array<Sourced<"DOAJ" | "OpenAlex">>; examples: ArticleExample[];
};
export type JournalScore = {
  scope: number; articleType: number; constraints: number | null; transparency: number; total: number;
  matchedTerms: string[]; scopeExample?: ArticleExample; typeExample?: ArticleExample;
};
export type JournalMatch = JournalRecord & { score: JournalScore; relationship: "ijsds" | null };
export type JournalResponse = { version: number; matches: JournalMatch[]; coverage: Record<JournalProvider, "searched" | "partial" | "unavailable"> };

const languageStopWords = new Set("about across also among analysis and are based been being between both can case data does effect for from had has have how impact into its journal may more new not of on one our paper part research results review role study than that the their them these this those through using was were what when where which while will with within would".split(" "));
export function journalTerms(value: string) {
  const words = value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]{2,40}/gu) ?? [];
  return [...new Set(words.filter((word) => !languageStopWords.has(word) && /\p{L}/u.test(word)))];
}

export function savedManuscriptAbstract(draft: Draft) {
  let inAbstract = false;
  const paragraphs: string[] = [];
  for (const block of draft.content) {
    if (block.type === "sectionHeading") {
      if (inAbstract) break;
      inAbstract = block.attrs.id === "abstract" || /^(?:summary|abstract)$/iu.test(block.attrs.title.trim());
    } else if (inAbstract && block.type === "paragraph") {
      paragraphs.push((block.content ?? []).map((node) => node.type === "text" ? node.text : " ").join(""));
    }
  }
  return paragraphs.join(" ").replace(/\s+/g, " ").trim().slice(0, 3000).toWellFormed();
}

export function initialJournalKeywords(context: JournalContext) {
  return journalTerms(context.topic + " " + context.title).slice(0, 6).join(" ").slice(0, 180).toWellFormed();
}

export function journalUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1800) return;
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { return; }
}

export function journalIssn(value: unknown) {
  if (typeof value !== "string") return;
  const digits = value.trim().replace("-", "").toUpperCase();
  if (!/^\d{7}[\dX]$/.test(digits)) return;
  const checksum = [...digits].reduce((sum, digit, index) => sum + (digit === "X" ? 10 : Number(digit)) * (8 - index), 0);
  return checksum % 11 === 0 ? digits.slice(0, 4) + "-" + digits.slice(4) : undefined;
}

function sameIdentity(left: JournalRecord, right: JournalRecord) {
  return left.id === right.id || left.issns.some((id) => right.issns.includes(id));
}

function mergeFees(group: JournalRecord[]) {
  const records = group.flatMap(({ fees }) => fees ? [fees] : []);
  const [first] = records;
  if (!first) return;
  const values = records.map(({ value }) => value);
  const conflict = values.some((fee) => fee.conflict)
    || (values.some((fee) => fee.apc === false) && values.some((fee) => fee.apc === true || fee.maximumNeedsReview))
    || (values.some((fee) => fee.otherCharges === false) && values.some((fee) => fee.otherCharges === true));
  if (!conflict) return first;

  // Different directory entries for the same ISSN can disagree. Keep the policy links for review.
  const links = records.flatMap(({ publisherUrl, value }) => [publisherUrl, value.otherChargesUrl, ...value.additionalPolicies ?? []]);
  const policies = [...new Set(links.filter((url): url is string => Boolean(url)))];
  return { ...first, publisherUrl: policies[0], value: {
    apc: null, otherCharges: null, prices: [], conflict: true, additionalPolicies: policies.slice(1),
  } };
}

export function mergeJournalRecords(records: JournalRecord[]) {
  const preference = { doaj: 0, openalex: 1, crossref: 2 };
  const groups: JournalRecord[][] = [];
  for (const record of records) {
    const matching = groups.filter((group) => group.some((item) => sameIdentity(item, record)));
    const joined = matching.flat().concat(record);
    for (const group of matching) groups.splice(groups.indexOf(group), 1);
    groups.push(joined);
  }
  return groups.map((group): JournalRecord => {
    group.sort((a, b) => preference[a.identity.provider] - preference[b.identity.provider] || (a.id < b.id ? -1 : Number(a.id > b.id)));
    const preferred = group[0];
    const value = <K extends keyof JournalRecord>(key: K) => group.find((item) => item[key] !== undefined)?.[key];
    return { ...preferred, issns: [...new Set(group.flatMap(({ issns }) => issns))].sort(),
      publisher: value("publisher"), website: value("website"), scope: value("scope"), fees: mergeFees(group), access: value("access"),
      licences: value("licences"), editorial: value("editorial"), instructions: value("instructions"),
      indexing: [...new Map(group.flatMap(({ indexing }) => indexing).map((record) => [record.value, record])).values()],
      examples: [...new Map(group.flatMap(({ examples }) => examples).map((example) => [example.title.toLowerCase() + "|" + example.type, example])).values()].slice(0, 16),
    };
  });
}

export function journalConstraints(journal: JournalRecord, input: JournalSearchInput) {
  const checks: boolean[] = [];
  if (input.access === "open") checks.push(journal.access?.value === "open");
  if (input.fees === "none") checks.push(journal.fees?.value.apc === false && journal.fees.value.otherCharges === false && !journal.fees.value.conflict);
  if (input.indexing !== "any") checks.push(journal.indexing.some(({ value }) => value === (input.indexing === "doaj" ? "DOAJ" : "OpenAlex")));
  return { fits: checks.every(Boolean), score: checks.length ? 20 : null };
}

type RankingStage = "match" | "directory-lookup";

function rankScore(journal: JournalRecord, input: JournalSearchInput, context: JournalContext,
  stage: RankingStage): JournalScore | undefined {
  const constraints = journalConstraints(journal, input);
  if (!constraints.fits) return;
  const requested = journalTerms(input.keywords).slice(0, 10);
  const contextTerms = journalTerms([context.topic, context.title, context.abstract].join(" ")).filter((word) => !requested.includes(word)).slice(0, 36);
  const journalScope = [journal.title, ...(journal.scope?.value ?? [])].join(" ");
  const minimumMatches = Math.min(requested.length, 2);
  if (!minimumMatches) return;
  // Keep candidates eligible for a DOAJ lookup when scope evidence may still be missing.
  const evidence = stage === "directory-lookup"
    ? [{ text: [journalScope, ...journal.examples.map(({ title }) => title)].join(" "), article: undefined }]
    : [{ text: journalScope, article: undefined }, ...journal.examples.map((article) => ({ text: article.title, article }))];
  const strongest = evidence.flatMap(({ text, article }) => {
    const terms = new Set(journalTerms(text));
    const matchedTerms = requested.filter((word) => terms.has(word));
    if (matchedTerms.length < minimumMatches) return [];
    const requestedFit = matchedTerms.length / requested.length;
    const contextFit = contextTerms.length ? contextTerms.filter((word) => terms.has(word)).length / contextTerms.length : requestedFit;
    return [{ matchedTerms, scopeExample: article, score: 50 * (0.85 * requestedFit + 0.15 * contextFit) }];
  }).sort((a, b) => b.score - a.score)[0];
  if (!strongest) return;
  const scope = Math.round(strongest.score);
  const typeExample = journal.examples.find(({ type }) => type === input.articleType);
  const articleType = typeExample ? 20 : 0;
  const transparency = (journal.instructions ? 5 : 0) + (journal.editorial ? 5 : 0);
  return { scope, articleType, transparency, constraints: constraints.score, matchedTerms: strongest.matchedTerms,
    scopeExample: strongest.scopeExample, typeExample,
    total: scope + articleType + transparency + (constraints.score ?? 0) };
}

export function journalScopeEvidence(match: JournalMatch) {
  const example = match.score.scopeExample;
  if (example) return { url: example.evidence.url, label: `${example.title} (${example.year})` };
  return { url: match.scope?.evidence.url ?? match.identity.url,
    label: match.scope?.value.length ? "the journal title and scope metadata" : "the journal title" };
}

export function journalRelationship(journal: JournalRecord): JournalMatch["relationship"] {
  return journal.issns.includes("3115-6940") || journal.title.trim().replace(/\s*\(IJSDS\)\s*$/iu, "").toLowerCase()
    === "international journal of social work and development studies" ? "ijsds" : null;
}

export function rankJournals(journals: JournalRecord[], input: JournalSearchInput, context: JournalContext,
  stage: RankingStage = "match") {
  return journals.flatMap((journal) => {
    const score = rankScore(journal, input, context, stage);
    return score ? [{ ...journal, score }] : [];
  }).sort((a, b) => b.score.total - a.score.total || b.score.scope - a.score.scope || a.title.localeCompare(b.title, "en")
    || (a.id < b.id ? -1 : Number(a.id > b.id)));
}

export function matchJournals(records: JournalRecord[], input: JournalSearchInput, context: JournalContext): JournalMatch[] {
  return rankJournals(mergeJournalRecords(records), input, context).slice(0, 12)
    .map((journal) => ({ ...journal, relationship: journalRelationship(journal) }));
}
