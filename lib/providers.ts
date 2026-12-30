import type { DiscoveryRecord, ReferenceRecord, SearchInput, Verification } from "./workflow.ts";
import type { PublicationNotice, PublicationStatus } from "./publication-status.ts";

type JsonObject = Record<string, unknown>;

export type VerificationResult = { status: Verification; reference: ReferenceRecord | null; publicationStatus?: PublicationStatus };
const fields = "id,display_name,doi,publication_year,authorships,primary_location,abstract_inverted_index,is_retracted,biblio";
const workPattern = /^https:\/\/openalex\.org\/(W[1-9]\d{0,18})$/;

function object(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, max = 600) {
  return typeof value === "string" ? value.trim().slice(0, max) || null : null;
}

function year(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1400 && value <= 2200 ? value : null;
}

export function normalizeDoi(value: unknown) {
  if (typeof value !== "string" || value.length > 1000) return null;
  const raw = value.trim();
  const prefix = /^https?:\/\/(?:dx\.)?doi\.org\//i;
  let input = raw.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "");
  if (prefix.test(raw)) {
    try { input = decodeURIComponent(input.split(/[?#]/, 1)[0]); }
    catch { return null; }
  }
  input = input.toLowerCase();
  if (!input || input.length > 400 || !input.isWellFormed() ||
    !/^10\.\d{4,9}\/[^\s]+$/.test(input) || /\p{Cc}/u.test(input)) return null;
  return input.split("/").some((segment) => segment === "." || segment === "..") ? null : input;
}

function doiPath(doi: string) {
  return doi.split("/").map(encodeURIComponent).join("/");
}

function words(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function reconstructAbstract(value: unknown) {
  const tokens: string[] = [];
  for (const [word, offsets] of Object.entries(object(value))) {
    for (const offset of list(offsets)) {
      if (typeof offset === "number" && Number.isInteger(offset) && offset >= 0 && offset < 1200) tokens[offset] = word.slice(0, 160);
    }
  }
  const combined = tokens.filter(Boolean).join(" ");
  return combined.length > 2600 ? combined.slice(0, 2600).trimEnd() + "…" : combined || null;
}

export function toDiscoveryRecord(input: unknown, retrievedAt: string): DiscoveryRecord | null {
  const work = object(input);
  const id = workPattern.exec(text(work.id) ?? "");
  const title = text(work.display_name);
  if (!id || !title) return null;
  const doi = normalizeDoi(work.doi);
  const { volume, issue, first_page: first, last_page: last } = object(work.biblio);
  const pages = doi && typeof volume === "string" && typeof issue === "string" &&
    typeof first === "string" && typeof last === "string" &&
    /^[1-9]\d{0,7}$/.test(first) && /^[1-9]\d{0,7}$/.test(last) && Number(last) > Number(first) &&
    volume.length <= 32 && issue.length <= 32 ? { doi, volume, issue, first, last } : null;
  const authorships = list(work.authorships);
  const authors = authorships.slice(0, 100)
    .map((entry) => {
      const authorship = object(entry);
      const creditedName = text(authorship.raw_author_name, 200);
      return creditedName && nameWords(creditedName) ? creditedName : text(object(authorship.author).display_name, 200);
    })
    .filter((name): name is string => name !== null);

  return {
    workId: id[1],
    title,
    doi,
    ...(pages && { openAlexPages: pages }),
    authors,
    ...((work.is_authors_truncated === true || authors.length !== authorships.length) && { incompleteAuthors: true }),
    year: year(work.publication_year),
    publication: text(object(object(work.primary_location).source).display_name, 300),
    abstract: reconstructAbstract(work.abstract_inverted_index),
    url: id[0],
    retrievedAt,
    ...(typeof work.is_retracted === "boolean" && {
      publicationStatus: { openAlex: { checkedAt: retrievedAt, retracted: work.is_retracted } },
    }),
  };
}

function openAlexUrl(path: string) {
  const url = new URL(path, "https://api.openalex.org");
  url.searchParams.set("select", fields);
  const key = process.env.OPENALEX_API_KEY;
  if (key) url.searchParams.set("api_key", key);
  return url;
}

export type OpenAlexUsage = { httpStatus: number; credits: number | null };

async function openAlex(url: URL, signal?: AbortSignal, onUsage?: (usage: OpenAlexUsage) => void) {
  const timeout = AbortSignal.timeout(9000);
  const response = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    cache: "no-store",
  });
  if (onUsage) {
    const raw = response.headers.get("X-RateLimit-Credits-Used");
    const credits = raw && /^\d{1,16}(\.\d{1,8})?$/.test(raw) ? Number(raw) : null;
    onUsage({ httpStatus: response.status, credits });
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("OpenAlex request failed.");
  return response.json() as Promise<unknown>;
}

export async function searchWorks(input: SearchInput, signal?: AbortSignal, onUsage?: (usage: OpenAlexUsage) => void) {
  const url = openAlexUrl("/works");
  url.searchParams.set("select", fields + ",is_authors_truncated");
  const filters: string[] = [];
  if (input.year !== "all") filters.push("from_publication_date:" + input.year + "-01-01");
  if (input.access !== "all") filters.push("has_abstract:" + (input.access === "abstract"));
  if (input.publication !== "all") filters.push("type:" + input.publication);
  if (input.subject) filters.push("topics.domain.id:" + input.subject);
  if (input.affiliationCountry) filters.push("authorships.countries:" + input.affiliationCountry);
  if (filters.length) url.searchParams.set("filter", filters.join(","));
  url.searchParams.set("search", input.query);
  url.searchParams.set("per_page", "15");
  const result = object(await openAlex(url, signal, onUsage));
  if (!Array.isArray(result.results)) throw new Error("OpenAlex returned an invalid search response.");
  const time = new Date().toISOString();
  const records = result.results.flatMap((work) => {
    const record = toDiscoveryRecord(work, time);
    return record ? [record] : [];
  });
  if (result.results.length > 0 && records.length === 0) {
    throw new Error("OpenAlex returned no readable search records.");
  }
  return records;
}

export async function getWork(id: string, signal?: AbortSignal) {
  const result = await openAlex(openAlexUrl("/works/" + id), signal);
  const record = toDiscoveryRecord(result, new Date().toISOString());
  return record?.workId === id ? record : null;
}

function crossrefAuthors(work: JsonObject) {
  const names: ReferenceRecord["author"] = [];
  for (const raw of list(work.author).slice(0, 100)) {
    const name = object(raw);
    const family = text(name.family, 200);
    const given = text(name.given, 200);
    const suffix = text(name.suffix, 40);
    const literal = text(name.name, 200);
    if (family) names.push({ family, ...(given && { given }), ...(suffix && { suffix }) });
    else if (literal) names.push({ literal });
  }
  return names;
}

function crossrefTitle(work: JsonObject) {
  const title = text(list(work.title)[0]);
  const subtitle = text(list(work.subtitle)[0], 260);
  return title && subtitle && !words(title).endsWith(words(subtitle)) ? title + ": " + subtitle : title;
}

function crossrefYear(work: JsonObject) {
  return [work.published, work["published-print"], work["published-online"], work.issued]
    .map((date) => year(list(list(object(date)["date-parts"])[0])[0]))
    .find((date) => date !== null) ?? null;
}

function toReference(work: JsonObject, fallbackDoi: string): ReferenceRecord | null {
  const title = crossrefTitle(work);
  const issued = crossrefYear(work);
  const names = crossrefAuthors(work);
  // Skipping a malformed entry would change the publication order, including the lead author.
  if (!title || !issued || !names.length || names.length !== list(work.author).length) return null;
  const type = work.type === "monograph" || work.type === "book" || work.type === "edited-book"
    ? "book" : work.type === "report" ? "report" : work.type === "proceedings-article"
      ? "paper-conference" : work.type === "book-chapter" ? "chapter" : "article-journal";
  const reference: ReferenceRecord = {
    DOI: fallbackDoi, type, title, author: names, issued: { "date-parts": [[issued]] },
  };
  const container = text(list(work["container-title"])[0], 350);
  if (container) reference["container-title"] = container;
  for (const field of ["publisher", "volume", "issue", "page", "number"] as const) {
    const value = text(work[field], 220);
    if (value) reference[field] = value;
  }
  const articleNumber = text(work["article-number"], 220);
  if (type === "article-journal" && articleNumber && (!reference.page || reference.page === articleNumber)) {
    reference.number = articleNumber;
    delete reference.page;
  }
  return reference;
}

function nameWords(name: string) {
  return words(name.replace(/['’]/g, "")).replace(/ı/g, "i");
}

function authorMatches(display: string, author: ReferenceRecord["author"][number]) {
  let name = nameWords(display);
  if (author.literal) return name === nameWords(author.literal);
  const family = nameWords(author.family ?? "");
  const suffix = nameWords(author.suffix ?? "");
  if (suffix && name.endsWith(" " + suffix)) name = name.slice(0, -suffix.length - 1);
  if (name === family) return true;
  // OpenAlex display names can put the family name first or last.
  const given = name.endsWith(" " + family) ? name.slice(0, -family.length - 1)
    : name.startsWith(family + " ") ? name.slice(family.length + 1) : null;
  if (given === null) return false;
  if (!author.given) return true;
  const expected = nameWords(author.given).split(" ");
  // Compare shared positions. An omitted middle name supplies no contrary evidence.
  return given.split(" ").every((part, index) => {
    const other = expected[index];
    return !other || part === other || (part[0] === other[0] && (part.length === 1 || other.length === 1));
  });
}

export function assessMetadata(record: DiscoveryRecord, metadata: unknown): VerificationResult {
  const work = object(metadata);
  const doi = normalizeDoi(work.DOI);
  if (!doi || !record.doi) return { status: "unresolved", reference: null };
  if (doi !== record.doi) return { status: "conflict", reference: null };
  const reference = toReference(work, doi);
  const title = words(record.title);
  const mainTitle = words(text(list(work.title)[0]) ?? "");
  if (!reference || !title || !mainTitle || !record.year || !record.authors.length || record.incompleteAuthors ||
    record.authors.some((name) => !nameWords(name)) ||
    reference.author.some((name) => !nameWords(name.family ?? name.literal ?? ""))) {
    return { status: "unresolved", reference: null };
  }
  const matchingTitle = title === mainTitle || title === words(reference.title);
  const matchingAuthors = record.authors.every((name, index) =>
    reference.author[index] && authorMatches(name, reference.author[index]));
  const matches = matchingAuthors && matchingTitle && record.year === reference.issued["date-parts"][0][0];

  if (!matches) return { status: "conflict", reference: null };

  // Some Crossref journal records supply only the first page. Never borrow
  // pagination from another DOI, even when both versions share a venue.
  const pages = record.openAlexPages;
  if (pages && pages.doi === doi && work.type === "journal-article" && !work["article-number"] &&
    !reference.number && reference.page === pages.first &&
    reference.volume === pages.volume && reference.issue === pages.issue) {
    reference.page = pages.first + "-" + pages.last;
  }
  return { status: "verified", reference };
}

function crossrefUrl(path: string) {
  const url = new URL(path, "https://api.crossref.org");
  const mailto = process.env.CROSSREF_MAILTO;
  if (mailto) url.searchParams.set("mailto", mailto);
  return url;
}

async function crossrefRequest(url: URL, signal?: AbortSignal, onStatus?: (status: number) => void) {
  const timeout = AbortSignal.timeout(9000);
  const response = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    cache: "no-store",
    headers: { Accept: "application/json", "User-Agent": "PenPal research workspace" },
  });
  onStatus?.(response.status);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Crossref request failed.");
  return object(object(await response.json()).message);
}

async function crossrefWork(doi: string, signal?: AbortSignal) {
  const work = await crossrefRequest(crossrefUrl("/works/" + doiPath(doi)), signal);
  if (!work) return null;
  if (!Object.keys(work).length) throw new Error("Crossref returned an invalid work.");
  return work;
}

const updateTypes: Readonly<Record<string, PublicationNotice["kind"] | undefined>> = {
  correction: "correction", corrigendum: "correction", erratum: "correction",
  retraction: "retraction", partial_retraction: "partial-retraction", "partial-retraction": "partial-retraction",
  expression_of_concern: "expression-of-concern", "expression-of-concern": "expression-of-concern",
  withdrawal: "withdrawal", reinstatement: "reinstatement",
};

export function crossrefPublicationStatus(doi: string, metadata: unknown, checkedAt: string): PublicationStatus | undefined {
  const work = object(metadata);
  if (normalizeDoi(work.DOI) !== doi || (work["updated-by"] !== undefined && !Array.isArray(work["updated-by"]))) return;
  const limit = 30;
  const notices = new Map<string, PublicationNotice>();
  const kinds = new Set<PublicationNotice["kind"]>();
  let truncated = false;
  for (const entry of list(work["updated-by"])) {
    const update = object(entry);
    const rawType = text(update.type, 80);
    if (!rawType || !Object.hasOwn(updateTypes, rawType)) continue;
    const kind = updateTypes[rawType];
    if (!kind || (truncated && kinds.has(kind))) continue;
    const date = text(object(update.updated)["date-time"], 48)?.match(/^\d{4}-\d{2}-\d{2}(?=T|$)/)?.[0] ?? null;
    const noticeDoi = normalizeDoi(update.DOI);
    const link = noticeDoi === doi ? null : noticeDoi;
    const origin = update.source === "retraction-watch" || update.source === "publisher" ? update.source : null;
    const key = JSON.stringify([kind, link, date, origin]);
    if (notices.has(key)) continue;
    if (notices.size >= limit) {
      truncated = true;
      if (kinds.has(kind)) continue;
    }
    kinds.add(kind);
    notices.set(key, { kind, doi: link, date, origin });
  }

  // Reserve a slot for each kind still to come. Keep provider order without
  // allowing early corrections to crowd out a later retraction.
  const shown: PublicationNotice[] = [];
  for (const notice of notices.values()) {
    kinds.delete(notice.kind);
    if (shown.length + kinds.size < limit) shown.push(notice);
  }
  return { crossref: { checkedAt, notices: shown, allUpdatesChecked: true, ...(truncated && { truncated }) } };
}

export async function fetchPublicationStatus(record: Pick<DiscoveryRecord, "workId" | "doi">, signal: AbortSignal) {
  const { workId, doi } = record;
  const [open, crossref] = await Promise.allSettled([
    workId ? getWork(workId, signal) : null,
    doi ? crossrefWork(doi, signal) : null,
  ]);
  signal.throwIfAborted();
  const work = open.status === "fulfilled" ? open.value : null;
  const openAlexStatus = work && work.workId === workId && (!doi || !work.doi || work.doi === doi)
    ? work.publicationStatus : undefined;
  const crossrefStatus = doi && crossref.status === "fulfilled"
    ? crossrefPublicationStatus(doi, crossref.value, new Date().toISOString()) : undefined;
  return { status: { ...openAlexStatus, ...crossrefStatus },
    incomplete: Boolean((workId && !openAlexStatus) || (doi && !crossrefStatus)) };
}

function verifyWithPublicationStatus(record: DiscoveryRecord, metadata: unknown): VerificationResult {
  const result = assessMetadata(record, metadata);
  const publicationStatus = record.doi ? crossrefPublicationStatus(record.doi, metadata, new Date().toISOString()) : undefined;
  return publicationStatus ? { ...result, publicationStatus } : result;
}

function crossrefRecord(work: JsonObject, retrievedAt: string): DiscoveryRecord | null {
  const doi = normalizeDoi(work.DOI);
  const title = crossrefTitle(work);
  if (!doi || !title) return null;
  return {
    workId: null, provider: "crossref", doi, title, abstract: null, retrievedAt,
    authors: crossrefAuthors(work).map(({ literal, given, family, suffix }) => literal ?? [given, family, suffix].filter(Boolean).join(" ")),
    year: crossrefYear(work),
    publication: text(list(work["container-title"])[0], 350) ?? text(work.publisher, 350),
    url: "https://doi.org/" + doiPath(doi),
  };
}

const crossrefTypes = {
  article: ["journal-article", "proceedings-article"],
  book: ["book", "monograph", "edited-book", "reference-book"],
  report: ["report"],
};

export async function searchCrossref(input: SearchInput, signal?: AbortSignal, onStatus?: (status: number) => void) {
  const url = crossrefUrl("/works");
  url.searchParams.set("query.bibliographic", input.query);
  url.searchParams.set("rows", "15");
  url.searchParams.set("select", "DOI,title,subtitle,author,published,published-print,published-online,issued,container-title,publisher");
  const filters: string[] = [];
  if (input.year !== "all") filters.push("from-pub-date:" + input.year + "-01-01");
  if (input.publication !== "all") filters.push(...crossrefTypes[input.publication].map((type) => "type:" + type));
  if (filters.length) url.searchParams.set("filter", filters.join(","));
  const result = await crossrefRequest(url, signal, onStatus);
  if (!Array.isArray(result?.items)) throw new Error("Crossref returned an invalid search response.");
  const retrievedAt = new Date().toISOString();
  const records = result.items.flatMap((item) => crossrefRecord(object(item), retrievedAt) ?? []);
  if (result.items.length && !records.length) throw new Error("Crossref returned no readable search records.");
  return records;
}

export function mergeDiscoveryRecords(openAlex: DiscoveryRecord[], crossref: DiscoveryRecord[]) {
  const byIdentifier = new Map<string, DiscoveryRecord>();
  for (const record of [...openAlex, ...crossref]) {
    const key = record.doi ? "doi:" + record.doi : "openalex:" + record.workId;
    const previous = byIdentifier.get(key);
    if (!previous) {
      byIdentifier.set(key, record);
    } else if (record.provider === "crossref" && previous.provider !== "crossref" && !previous.crossrefMatch) {
      const { title, authors, year, publication, url, retrievedAt } = record;
      byIdentifier.set(key, { ...previous, crossrefMatch: { title, authors, year, publication, url, retrievedAt } });
    }
  }
  return [...byIdentifier.values()];
}

export async function verifyWork(record: DiscoveryRecord, signal?: AbortSignal): Promise<VerificationResult> {
  if (!record.doi) return { status: "unresolved", reference: null };
  try {
    return verifyWithPublicationStatus(record, await crossrefWork(record.doi, signal));
  } catch {
    return { status: "unavailable", reference: null };
  }
}

function isPublishedDoiAtSameVenue(work: unknown, canonicalDoi: string, requestedDoi: string) {
  const venues = list(object(work).locations).flatMap((raw) => {
    const location = object(raw);
    const venue = text(object(location.source).id);
    const doi = normalizeDoi(location.doi);
    return location.version === "publishedVersion" && venue && doi ? [{ venue, doi }] : [];
  });
  const canonicalVenues = new Set(venues.filter(({ doi }) => doi === canonicalDoi).map(({ venue }) => venue));
  return venues.some(({ doi, venue }) => doi === requestedDoi && canonicalVenues.has(venue));
}

export async function resolveDoi(doi: string, signal?: AbortSignal): Promise<{
  record: DiscoveryRecord;
  verification: VerificationResult;
} | null> {
  const openAlexDoiUrl = openAlexUrl("/works/doi:" + doiPath(doi));
  openAlexDoiUrl.searchParams.set("select", fields + ",locations");
  const [openAlexWork, crossref] = await Promise.allSettled([
    openAlex(openAlexDoiUrl, signal),
    crossrefWork(doi, signal),
  ]);
  const retrievedAt = new Date().toISOString();
  const openRecord = openAlexWork.status === "fulfilled" ? toDiscoveryRecord(openAlexWork.value, retrievedAt) : null;
  const crossRecord = crossref.status === "fulfilled" ? crossref.value : null;
  const statusFromCrossref = crossrefPublicationStatus(doi, crossRecord, retrievedAt);

  if (openRecord?.doi === doi) {
    const verification = crossref.status === "rejected"
      ? { status: "unavailable" as const, reference: null }
      : assessMetadata(openRecord, crossRecord);
    const record = statusFromCrossref
      ? { ...openRecord, publicationStatus: { ...openRecord.publicationStatus, ...statusFromCrossref } } : openRecord;
    return { record, verification };
  }

  const metadata = crossRecord && crossrefRecord(crossRecord, retrievedAt);
  if (metadata?.doi === doi) {
    if (openRecord?.doi && openAlexWork.status === "fulfilled" && isPublishedDoiAtSameVenue(openAlexWork.value, openRecord.doi, doi)) {
      const record = { ...openRecord, doi, publication: metadata.publication, abstract: null, publicationStatus: statusFromCrossref };
      const verification = assessMetadata(record, crossRecord);
      if (verification.status === "verified") return { record, verification };
    }
    const status = openRecord?.doi ? "conflict" : openAlexWork.status === "rejected" ? "unavailable" : "unresolved";
    return {
      record: { ...metadata, publicationStatus: statusFromCrossref },
      verification: { status, reference: null },
    };
  }

  if (openAlexWork.status === "fulfilled" && openAlexWork.value === null &&
    crossref.status === "fulfilled" && crossref.value === null) return null;
  throw new Error("Could not resolve the requested DOI.");
}
