import type { DiscoveryRecord, ReferenceRecord, SearchInput, Verification } from "./workflow.ts";

type JsonObject = Record<string, unknown>;
type VerificationResult = { status: Verification; reference: ReferenceRecord | null };
const fields = "id,display_name,doi,publication_year,authorships,primary_location,abstract_inverted_index";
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
  const input = text(value, 1000)?.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, "").toLowerCase();
  if (!input || input.length > 400 || !/^10\.\d{4,9}\/[^\s]+$/.test(input)) return null;
  return input.split("/").some((segment) => segment === "." || segment === "..") ? null : input;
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
  const authors = list(work.authorships).slice(0, 100)
    .map((entry) => text(object(object(entry).author).display_name, 200))
    .filter((name): name is string => name !== null);

  return {
    workId: id[1],
    title,
    doi: normalizeDoi(work.doi),
    authors,
    year: year(work.publication_year),
    publication: text(object(object(work.primary_location).source).display_name, 300),
    abstract: reconstructAbstract(work.abstract_inverted_index),
    url: id[0],
    retrievedAt,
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
  const filters: string[] = [];
  if (input.year !== "all") filters.push("from_publication_date:" + input.year + "-01-01");
  if (input.access !== "all") filters.push("has_abstract:" + (input.access === "abstract"));
  if (input.publication !== "all") filters.push("type:" + input.publication);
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
  return toDiscoveryRecord(result, new Date().toISOString());
}

function toReference(work: JsonObject, fallbackDoi: string): ReferenceRecord | null {
  const title = text(list(work.title)[0]);
  const subtitle = text(list(work.subtitle)[0], 260);
  const completeTitle = title && subtitle && !words(title).endsWith(words(subtitle)) ? title + ": " + subtitle : title;
  const issued = [work.published, work["published-print"], work["published-online"], work.issued]
    .map((date) => year(list(list(object(date)["date-parts"])[0])[0]))
    .find((date) => date !== null);
  const names: ReferenceRecord["author"] = [];
  for (const raw of list(work.author).slice(0, 100)) {
    const name = object(raw);
    const family = text(name.family, 200);
    const given = text(name.given, 200);
    const literal = text(name.name, 200);
    if (family) names.push(given ? { family, given } : { family });
    else if (literal) names.push({ literal });
  }

  if (!title || !completeTitle || !issued || !names.length) return null;
  const type = work.type === "monograph" || work.type === "book" || work.type === "edited-book"
    ? "book" : work.type === "report" ? "report" : work.type === "proceedings-article"
      ? "paper-conference" : work.type === "book-chapter" ? "chapter" : "article-journal";
  const reference: ReferenceRecord = {
    DOI: fallbackDoi, type, title: completeTitle, author: names, issued: { "date-parts": [[issued]] },
  };
  const container = text(list(work["container-title"])[0], 350);
  if (container) reference["container-title"] = container;
  for (const field of ["publisher", "volume", "issue", "page", "number"] as const) {
    const value = text(work[field], 220);
    if (value) reference[field] = value;
  }
  return reference;
}

export function assessMetadata(record: DiscoveryRecord, metadata: unknown): VerificationResult {
  const work = object(metadata);
  const doi = normalizeDoi(work.DOI);
  if (!doi || !record.doi) return { status: "unresolved", reference: null };
  if (doi !== record.doi) return { status: "conflict", reference: null };
  const reference = toReference(work, doi);
  if (!reference || !record.year || !record.authors[0]) return { status: "unresolved", reference: null };

  const firstAuthor = words(record.authors[0]);
  const expectedAuthor = reference.author[0];
  const authorMatches = expectedAuthor.family
    ? firstAuthor.endsWith(" " + words(expectedAuthor.family)) ||
      firstAuthor.startsWith(words(expectedAuthor.family) + " ") ||
      firstAuthor === words(expectedAuthor.family)
    : firstAuthor === words(expectedAuthor.literal ?? "");
  const matchingTitle = [reference.title, text(list(work.title)[0]) ?? ""]
    .some((title) => words(title) === words(record.title));
  const matches = authorMatches && matchingTitle && record.year === reference.issued["date-parts"][0][0];

  return matches ? { status: "verified", reference } : { status: "conflict", reference: null };
}

export async function verifyWork(record: DiscoveryRecord, signal?: AbortSignal): Promise<VerificationResult> {
  if (!record.doi) return { status: "unresolved", reference: null };
  const doiPath = record.doi.split("/").map(encodeURIComponent).join("/");
  const url = new URL("/works/" + doiPath, "https://api.crossref.org");
  const mailto = process.env.CROSSREF_MAILTO;
  if (mailto) url.searchParams.set("mailto", mailto);

  try {
    const timeout = AbortSignal.timeout(9000);
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "PenPal research workspace" },
    });
    if (response.status === 404) return { status: "unresolved", reference: null };
    if (!response.ok) return { status: "unavailable", reference: null };
    return assessMetadata(record, object(await response.json()).message);
  } catch {
    return { status: "unavailable", reference: null };
  }
}
