import { journalIssn, journalTerms, journalUrl, matchJournals, mergeJournalRecords, rankJournals, type JournalContext,
  type JournalEvidence, type JournalRecord, type JournalResponse, type JournalSearchInput } from "./journal-match.ts";
import { crossrefPublicationStatus, normalizeDoi } from "./providers.ts";

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown) => Array.isArray(value) ? value as unknown[] : [];
const text = (value: unknown, limit = 350) => typeof value === "string"
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, limit).toWellFormed() : "";
const texts = (values: unknown[], limit = 14) => [...new Set(values.map((value) => text(value, 160)).filter(Boolean))].slice(0, limit);
const issnsOf = (values: unknown[]) => [...new Set(values.flatMap((value) => journalIssn(value) ?? []))].slice(0, 6);
const bool = (value: unknown) => typeof value === "boolean" ? value : null;
const source = <T>(value: T, evidence: JournalEvidence, url?: unknown) => ({ value, evidence, publisherUrl: journalUrl(url) });
const publicationYear = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 1000 && value <= 9999 ? value : undefined;

export function parseDoajJournal(input: unknown, retrievedAt: string): JournalRecord | undefined {
  const record = object(input);
  const id = text(record.id, 40);
  if (!/^[a-f0-9]{32}$/.test(id) || object(record.admin).in_doaj === false) return;
  const data = object(record.bibjson);
  const title = text(data.title);
  const issns = issnsOf([data.eissn, data.pissn]);
  if (!title || !issns.length) return;
  const evidence = { provider: "doaj", url: "https://doaj.org/toc/" + issns[0], retrievedAt } as const;
  const refs = object(data.ref);
  const apc = object(data.apc);
  const other = object(data.other_charges);
  const editorial = object(data.editorial);
  // Inspect every maximum before truncating the price list for display. A second listing
  // may supply a conflicting no-fee claim even when this one has no explicit APC flag.
  const maximumNeedsReview = apc.max != null && (!Array.isArray(apc.max) ||
    apc.max.some((entry) => object(entry).price !== 0));
  const fees = { apc: bool(apc.has_apc), otherCharges: bool(other.has_other_charges), otherChargesUrl: journalUrl(other.url),
    maximumNeedsReview, conflict: apc.has_apc === false && maximumNeedsReview,
    prices: list(apc.max).flatMap((entry) => {
      const { price, currency } = object(entry);
      return typeof price === "number" && Number.isFinite(price) && price >= 0 && typeof currency === "string" && /^[A-Z]{3}$/.test(currency)
        ? [{ amount: price, currency }] : [];
    }).slice(0, 8) };
  const scope = texts([...list(data.keywords), ...list(data.subject).map((term) => object(term).term)]);
  const licenceRecords = list(data.license).map(object);
  const licence = texts(licenceRecords.map(({ type }) => type));
  const process = texts(list(editorial.review_process));
  const instructions = journalUrl(refs.author_instructions);
  return { id: `doaj:${id}`, title, issns, identity: evidence, publisher: text(object(data.publisher).name) || undefined,
    website: journalUrl(refs.journal), indexing: [source("DOAJ", evidence)], examples: [],
    access: source("open", evidence, refs.oa_statement), scope: scope.length || journalUrl(refs.aims_scope) ? source(scope, evidence, refs.aims_scope) : undefined,
    fees: fees.apc !== null || fees.otherCharges !== null || maximumNeedsReview ? source(fees, evidence, apc.url ?? other.url) : undefined,
    licences: licence.length ? source(licence, evidence, refs.license_terms ?? licenceRecords[0]?.url) : undefined,
    editorial: process.length ? source(process, evidence, editorial.review_url) : undefined,
    instructions: instructions ? source(instructions, evidence, instructions) : undefined,
  };
}

function articleType(title: string, declared?: unknown) {
  if (declared === "review" || /\b(?:scoping review|systematic review|literature review|meta[- ]analysis|umbrella review)\b/iu.test(title)) return "review";
  if (/\b(?:conceptual framework|theoretical framework|conceptual analysis|theoretical analysis|theoretical model)\b/iu.test(title)) return "theoretical";
  if (/\b(?:randomi[sz]ed|controlled trial|cohort|cross[- ]sectional|case study|survey|empirical|regression|experiment)\b/iu.test(title)) return "research";
  return null;
}

function isPublicationNotice(title: string, declared?: unknown) {
  return declared === "erratum" || declared === "retraction" ||
    /^(?:(?:author|publisher|editorial)\s+)?(?:correction|erratum|corrigendum|retraction)(?:\s*[:–—-]|\s+(?:to|for)\b)/iu.test(title) ||
    /^(?:retraction of|expression of concern)\b/iu.test(title);
}

export function parseOpenAlexJournal(input: unknown, retrievedAt: string, retractedDois?: Set<string>): JournalRecord | undefined {
  const work = object(input);
  const doi = normalizeDoi(work.doi);
  const retracted = work.is_retracted === true;
  if (retracted && doi) retractedDois?.add(doi);
  const data = object(object(work.primary_location).source);
  const journalId = /^https:\/\/openalex\.org\/(S[1-9]\d{0,18})$/.exec(text(data.id, 60));
  const workId = /^https:\/\/openalex\.org\/(W[1-9]\d{0,18})$/.exec(text(work.id, 60));
  const title = text(data.display_name);
  const article = text(work.title);
  const year = publicationYear(work.publication_year);
  if (!journalId || !workId || !title || data.type !== "journal" || data.is_suspected_hijacked === true) return;
  const evidence = { provider: "openalex", url: `https://openalex.org/sources/${journalId[1]}`, retrievedAt } as const;
  return { id: `openalex:${journalId[1]}`, title, issns: issnsOf([data.issn_l, ...list(data.issn)]), identity: evidence,
    publisher: text(data.host_organization_name) || undefined, indexing: [source("OpenAlex", evidence)],
    access: typeof data.is_oa === "boolean" ? source(data.is_oa ? "open" : "mixed-or-subscription", evidence) : undefined,
    examples: article && year && !retracted && !isPublicationNotice(article, work.type) ? [{
      title: article, year, ...(doi && { doi }), type: articleType(article, work.type), evidence: {
        ...evidence, url: `https://openalex.org/works/${workId[1]}`,
      },
    }] : [],
  };
}

export function parseCrossrefJournal(input: unknown, retrievedAt: string, retractedDois?: Set<string>): JournalRecord | undefined {
  const data = object(input);
  // A notice points to the affected work. Its own DOI is not the DOI being retracted.
  let retractionNotice = false;
  for (const change of list(data["update-to"])) {
    const update = object(change);
    if (update.type !== "retraction") continue;
    retractionNotice = true;
    const target = normalizeDoi(update.DOI);
    if (target) retractedDois?.add(target);
  }
  const doi = normalizeDoi(data.DOI);
  if (!doi) return;
  const retracted = crossrefPublicationStatus(doi, data, retrievedAt)?.crossref?.notices.some(({ kind }) => kind === "retraction");
  if (retracted) retractedDois?.add(doi);
  const title = text(list(data["container-title"])[0]);
  const article = text(list(data.title)[0]);
  const issueDate = list(object(data.published)["date-parts"])[0];
  const year = publicationYear(list(issueDate)[0]);
  const issns = issnsOf(list(data.ISSN));
  if (data.type !== "journal-article" || !title || !issns.length) return;
  const evidence = { provider: "crossref", url: "https://api.crossref.org/journals/" + issns[0], retrievedAt } as const;
  return { id: "crossref:" + issns[0], title, issns, identity: evidence, publisher: text(data.publisher) || undefined,
    examples: article && year && !retracted && !retractionNotice && !isPublicationNotice(article) ? [{
      title: article, year, doi, type: articleType(article),
      evidence: { ...evidence, url: "https://doi.org/" + doi.split("/").map(encodeURIComponent).join("/") },
    }] : [], indexing: [],
  };
}

type Fetcher = typeof fetch;
async function records<T>(url: URL, collection: (object: Record<string, unknown>) => unknown,
  parse: (value: unknown, retrievedAt: string) => T | undefined, fetcher: Fetcher, signal: AbortSignal) {
  const response = await fetcher(url, { signal, redirect: "error", cache: "no-store", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Journal provider unavailable.");
  const body = collection(object(await response.json()));
  if (!Array.isArray(body)) throw new Error("Journal response could not be read.");
  const retrievedAt = new Date().toISOString();
  const output = body.slice(0, 35).flatMap((value) => {
    const item = parse(value, retrievedAt);
    return item ? [item] : [];
  });
  if (body.length && !output.length) throw new Error("Journal provider returned no usable records.");
  return output;
}

const doajSearch = (query: string, size: number) => {
  const url = new URL("https://doaj.org/api/v3/search/journals/" + encodeURIComponent(query));
  url.searchParams.set("pageSize", String(size));
  return url;
};

export async function discoverJournals(input: JournalSearchInput, context: JournalContext,
  options: { signal: AbortSignal; openAlexKey?: string; crossrefMailto?: string; fetcher?: Fetcher }): Promise<JournalResponse> {
  const { fetcher = fetch } = options;
  const terms = journalTerms(input.keywords).slice(0, 10);
  const query = terms.join(" ");
  const currentYear = new Date().getUTCFullYear();
  const firstYear = currentYear - 4;
  const fromDate = `${firstYear}-01-01`;
  const crossref = new URL("https://api.crossref.org/works");
  // Keep the bounded Crossref response unprojected so both update-to and updated-by are available.
  crossref.search = new URLSearchParams({ "query.bibliographic": query, filter: `type:journal-article,from-pub-date:${fromDate}`, rows: "24" }).toString();
  if (options.crossrefMailto) crossref.searchParams.set("mailto", options.crossrefMailto);
  const openalex = new URL("https://api.openalex.org/works");
  const typeFilter = input.articleType === "review" ? "review" : "article|review";
  openalex.search = new URLSearchParams({ search: query, filter: `primary_location.source.type:journal,type:${typeFilter},from_publication_date:${fromDate}`,
    per_page: "24", select: "id,title,type,primary_location,publication_year,doi,is_retracted" }).toString();
  if (options.openAlexKey) openalex.searchParams.set("api_key", options.openAlexKey);
  const lookup = AbortSignal.any([options.signal, AbortSignal.timeout(7500)]);
  const searchDoaj = (query: string, size: number, signal: AbortSignal) =>
    records(doajSearch(query, size), ({ results }) => results, parseDoajJournal, fetcher, signal);
  const doajQuery = terms.slice(0, 6).join(" OR ");
  // Collect flags before applying journal and date criteria, then remove matching works across both feeds.
  const retractedDois = new Set<string>();
  let doajReduced = false;
  const [doaj, open, cross] = await Promise.allSettled([
    searchDoaj(doajQuery, 24, lookup).catch(async (failure: unknown) => {
      if (lookup.aborted || terms.length < 2) throw failure;
      const reduced = terms.slice(0, 2).sort().join(" OR ");
      const results = await searchDoaj(reduced === doajQuery ? terms[0] : reduced, 24, lookup);
      doajReduced = true;
      return results;
    }),
    records(openalex, ({ results }) => results, (item, at) => parseOpenAlexJournal(item, at, retractedDois), fetcher, lookup),
    records(crossref, ({ message }) => object(message).items, (item, at) => parseCrossrefJournal(item, at, retractedDois), fetcher, lookup),
  ]);
  const coverage: JournalResponse["coverage"] = {
    doaj: doaj.status === "fulfilled" ? doajReduced ? "partial" : "searched" : "unavailable",
    openalex: open.status === "fulfilled" ? "searched" : "unavailable",
    crossref: cross.status === "fulfilled" ? "searched" : "unavailable",
  };
  const articleMatches = [open, cross].flatMap((result) => result.status === "fulfilled" ? result.value : [])
    .filter(({ examples }) => examples.some(({ year, doi }) =>
      year >= firstYear && year <= currentYear && (!doi || !retractedDois.has(doi))));
  const found = [...(doaj.status === "fulfilled" ? doaj.value : []), ...articleMatches];
  const candidates = rankJournals(mergeJournalRecords(found), { ...input, access: "any", fees: "any", indexing: "any" }, context, "directory-lookup");
  const issns = [...new Set(candidates.filter(({ indexing }) => !indexing.some(({ value }) => value === "DOAJ"))
    .slice(0, 12).flatMap((item) => item.issns.slice(0, 2)))];
  if (issns.length && !options.signal.aborted) {
    try {
      const enrich = AbortSignal.any([options.signal, AbortSignal.timeout(4000)]);
      const extra = await searchDoaj(issns.map((issn) => "issn:" + issn).join(" OR "), 26, enrich);
      if (coverage.doaj === "unavailable") coverage.doaj = "partial";
      found.push(...extra.filter((item) => item.issns.some((issn) => issns.includes(issn))));
    } catch { if (coverage.doaj === "searched") coverage.doaj = "partial"; }
  }
  return { version: input.version, matches: matchJournals(found, input, context), coverage };
}
