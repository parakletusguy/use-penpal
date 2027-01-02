import assert from "node:assert/strict";
import test from "node:test";
import { journalIssn, journalScopeEvidence, journalSearchInput, matchJournals, mergeJournalRecords, rankJournals, savedManuscriptAbstract,
  type JournalRecord, type JournalSearchInput } from "../lib/journal-match.ts";
import { discoverJournals, parseCrossrefJournal, parseDoajJournal, parseOpenAlexJournal } from "../lib/journal-providers.ts";

const at = "2026-12-05T11:40:00Z";
const currentYear = new Date().getUTCFullYear();
const context = { title: "Household credit access", abstract: "Unpublished household survey in coastal districts", topic: "Financial inclusion" };
const input: JournalSearchInput = { version: 3, keywords: "credit finance", articleType: "research", fees: "any", access: "any", indexing: "any" };
const doi = "10.1111/example.2026";
const issn = "1932-6203";
const directory = { id: "d03a48463af545eabc6d02e52d7d8240", bibjson: {
  title: "Coastal Finance Review", eissn: issn, keywords: ["coastal finance", "rural credit"], publisher: { name: "Example publisher" },
  ref: { aims_scope: "https://example.org/scope", author_instructions: "https://example.org/guide", journal: "https://example.org/journal" },
  editorial: { review_process: ["Double anonymous peer review"], review_url: "https://example.org/review" },
  apc: { has_apc: false }, other_charges: { has_other_charges: false }, license: [{ type: "CC BY", url: "https://example.org/licence" }],
} };
const crossref = { DOI: doi, type: "journal-article", title: ["A credit access survey in coastal districts"],
  "container-title": ["Coastal Finance Review"], ISSN: [issn], published: { "date-parts": [[currentYear]] } };
const open = { id: "https://openalex.org/W55", type: "review", title: "A systematic review of rural credit", publication_year: currentYear,
  primary_location: { source: { id: "https://openalex.org/S42", display_name: "Coastal Finance Review", issn: [issn], is_oa: false, type: "journal" } } };

test("journal records retain authoritative links and never infer zero fees or index coverage from missing metadata", () => {
  assert.equal(journalIssn("19326203"), issn);
  assert.equal(journalIssn("1932-6204"), undefined);
  assert.equal(parseDoajJournal({ ...directory, admin: { in_doaj: false } }, at), undefined);
  assert.equal(parseOpenAlexJournal({ ...open, primary_location: { source: { ...open.primary_location.source, type: "repository" } } }, at), undefined);
  const searchRecord = parseCrossrefJournal(crossref, at)!;
  assert.deepEqual(searchRecord.indexing, []);
  assert.equal(searchRecord.fees, undefined);
  const incomplete = parseDoajJournal({ ...directory, bibjson: { ...directory.bibjson,
    other_charges: undefined, ref: { author_instructions: "javascript:alert(1)" } } }, at)!;
  assert.equal(incomplete.instructions, undefined);
  assert.equal(incomplete.fees?.value.otherCharges, null);
  assert.deepEqual(rankJournals([incomplete], { ...input, fees: "none" }, context), []);
  const merged = mergeJournalRecords([searchRecord, parseOpenAlexJournal(open, at)!, parseDoajJournal(directory, at)!]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].access?.value, "open");
  assert.equal(merged[0].scope?.publisherUrl, "https://example.org/scope");
  assert.equal(merged[0].instructions?.publisherUrl, "https://example.org/guide");
  assert.deepEqual(merged[0].indexing.map(({ value }) => value), ["DOAJ", "OpenAlex"]);
  const [ranked] = rankJournals(merged, { ...input, fees: "none", indexing: "doaj" }, context);
  assert.equal(ranked.score.constraints, 20);
  assert.equal(ranked.score.articleType, 20);
  assert.equal(ranked.score.transparency, 10);
  assert.equal(ranked.score.typeExample?.evidence.url, "https://doi.org/" + doi);
  assert.equal(ranked.score.typeExample?.year, currentYear);
  assert.equal(rankJournals(merged, { ...input, articleType: "review" }, context)[0].score.typeExample?.evidence.provider, "openalex");
});

test("a positive or unreadable maximum cannot qualify as confirmed no author fees", () => {
  const none = { ...input, fees: "none" } as const;
  const noCharge = { price: 0, currency: "USD" };
  const priced = { price: 1200, currency: "USD" };
  const listing = (max: unknown) => parseDoajJournal({ ...directory, bibjson: { ...directory.bibjson,
    apc: { has_apc: false, max, url: "https://example.org/fees" } } }, at)!;
  for (const max of [[priced], [...Array(8).fill(noCharge), priced], [{ price: "1200" }], priced]) {
    const journal = listing(max);
    assert.equal(rankJournals([journal], none, context).length, 0);
    const [unfiltered] = matchJournals([journal], input, context);
    assert.equal(unfiltered.fees?.value.conflict, true);
    assert.equal(unfiltered.fees?.publisherUrl, "https://example.org/fees");
  }
  for (const max of [[], [noCharge], null, undefined]) {
    assert.equal(matchJournals([listing(max)], none, context).length, 1);
  }
});

test("matching ISSNs cannot hide contradictory fee records in either order", () => {
  const noFees = parseDoajJournal(directory, at)!;
  const none = { ...input, fees: "none" } as const;
  for (const changes of [{ apc: { has_apc: true } }, { other_charges: { has_other_charges: true } },
    { apc: { max: [{ price: 35, currency: "USD" }] }, other_charges: undefined }]) {
    const paid = parseDoajJournal({ id: "f".repeat(32), bibjson: { ...directory.bibjson, ...changes } }, at)!;
    for (const journals of [[noFees, paid], [paid, noFees]]) {
      assert.equal(matchJournals(journals, none, context).length, 0);
      const [result] = matchJournals(journals, input, context);
      assert.equal(result.fees?.value.conflict, true);
      assert.equal(result.score.constraints, null);
    }
  }
  assert.equal(matchJournals([noFees, noFees], none, context).length, 1);
});

test("article evidence is recent while direct directory listings remain eligible", async () => {
  const firstYear = currentYear - 4;
  const searches: URL[] = [];
  const fetcher: typeof fetch = async (request) => {
    const url = new URL(String(request));
    searches.push(url);
    if (url.hostname === "doaj.org") return Response.json({ results: decodeURIComponent(url.pathname).includes("issn:") ? [] : [directory] });
    if (url.hostname === "api.crossref.org") {
      return Response.json({ message: { items: [
        { ...crossref, "container-title": ["Credit Finance Historical Record"], ISSN: ["0305-7410"], published: { "date-parts": [[firstYear - 1]] } },
        { ...crossref, "container-title": ["Current Credit Finance Journal"], ISSN: ["0033-5533"], published: { "date-parts": [[firstYear]] } },
        { ...crossref, "container-title": ["Undated Credit Finance Journal"], ISSN: ["0952-1895"], published: undefined },
      ] } });
    }
    return Response.json({ results: [{ ...open, publication_year: firstYear - 1 }] });
  };
  const result = await discoverJournals(input, context, { signal: new AbortController().signal, fetcher });
  assert.deepEqual(result.coverage, { doaj: "searched", openalex: "searched", crossref: "searched" });
  assert.deepEqual(result.matches.map(({ title }) => title).sort(), ["Coastal Finance Review", "Current Credit Finance Journal"]);
  assert.equal(result.matches.find(({ identity }) => identity.provider === "crossref")?.score.typeExample?.year, firstYear);
  assert.equal(result.matches.find(({ identity }) => identity.provider === "doaj")?.examples.length, 0);
  assert.ok(searches.some((url) => url.hostname === "api.crossref.org" && url.searchParams.get("filter")?.includes(`from-pub-date:${firstYear}-01-01`)));
  assert.ok(searches.some((url) => url.hostname === "api.openalex.org" && url.searchParams.get("filter")?.includes(`from_publication_date:${firstYear}-01-01`)));
});

test("IJSDS disclosure cannot change eligibility, scores, tie-breaks or placement", () => {
  const shape: JournalRecord = { id: "doaj:second", title: "Second credit finance journal", issns: ["3115-6940"],
    identity: { provider: "doaj", url: "https://doaj.org/toc/3115-6940", retrievedAt: at },
    indexing: [], examples: [], scope: undefined };
  const first = { ...shape, id: "doaj:first", title: "First credit finance journal", issns: ["1932-6203"] };
  const affiliated = matchJournals([shape, first], input, context);
  const unaffiliated = matchJournals([first, { ...shape, issns: ["0305-7410"] }], input, context);
  const expected = [first.id, shape.id];
  assert.deepEqual(affiliated.map(({ id }) => id), expected);
  assert.deepEqual(unaffiliated.map(({ id }) => id), expected);
  assert.deepEqual(affiliated.map(({ score }) => score), unaffiliated.map(({ score }) => score));
  assert.deepEqual(affiliated.map(({ relationship }) => relationship), [null, "ijsds"]);
  assert.deepEqual(unaffiliated.map(({ relationship }) => relationship), [null, null]);
  assert.deepEqual(matchJournals([shape, first], { ...input, indexing: "doaj" }, context), []);
});

test("multi-keyword matches need more than one shared topic term", () => {
  const narrow = parseDoajJournal(directory, at)!;
  const broad = { ...narrow, id: "doaj:broad", title: "Coastal Finance Policy", scope: undefined };
  assert.deepEqual(rankJournals([narrow, broad], input, context).map(({ id }) => id), [narrow.id]);
  assert.deepEqual(rankJournals([broad], { ...input, keywords: "finance" }, context).map(({ id }) => id), [broad.id]);
});

test("journal matches cite a scope or article that contains the required keywords together", () => {
  const context = { title: "Class size and reading achievement", topic: "Primary school reading", abstract: "" };
  const input: JournalSearchInput = { version: 5, keywords: "reading education", articleType: "research",
    access: "open", fees: "none", indexing: "doaj" };
  const withEvidence = parseDoajJournal({ ...directory, bibjson: {
    ...directory.bibjson, title: "Clinical Practice Review", keywords: ["medical education"],
  } }, at)!;
  const article = (title: string, path: string) => ({ title, type: "research" as const, year: currentYear,
    evidence: { provider: "crossref" as const, url: "https://doi.org/10.1111/" + path, retrievedAt: at } });
  const scattered = { ...withEvidence, examples: [
    article("Reading cardiac images", "images"), article("Survey of continuing medical education", "training"),
  ] };
  const scopeMatch = { ...withEvidence, id: "doaj:scope", issns: ["1068-2341"],
    title: "Reading Research", scope: { ...withEvidence.scope!, value: ["literacy education"] } };
  const topicalArticle = article("A study of reading education in primary classrooms", "classrooms");
  const articleMatch = { ...withEvidence, id: "doaj:article", issns: ["0952-1895"], title: "Interdisciplinary Studies",
    examples: [topicalArticle] };
  const matches = matchJournals([scattered, scopeMatch, articleMatch], input, context);
  assert.deepEqual(new Set(matches.map(({ id }) => id)), new Set([scopeMatch.id, articleMatch.id]));
  const byScope = matches.find(({ id }) => id === scopeMatch.id)!;
  const byArticle = matches.find(({ id }) => id === articleMatch.id)!;
  assert.equal(byScope.score.scopeExample, undefined);
  assert.deepEqual(byArticle.score.scopeExample, topicalArticle);
  assert.equal(journalScopeEvidence(byScope).url, scopeMatch.scope.evidence.url);
  assert.deepEqual(journalScopeEvidence(byArticle), {
    url: topicalArticle.evidence.url, label: `${topicalArticle.title} (${currentYear})`,
  });
  assert.deepEqual(journalScopeEvidence({ ...byScope, scope: undefined }), { url: byScope.identity.url, label: "the journal title" });
  assert.deepEqual(matches.map(({ score }) => score.matchedTerms), [["reading", "education"], ["reading", "education"]]);
});

test("publication notices cannot establish journal scope or article type", () => {
  const notices = [
    parseCrossrefJournal({ ...crossref, title: ["Correction to a study of reading education"] }, at)!,
    parseOpenAlexJournal({ ...open, type: "article", title: "Publisher correction: Reading education" }, at)!,
    parseOpenAlexJournal({ ...open, type: "erratum", title: "Primary school reading education" }, at)!,
  ];
  assert.ok(notices.every(({ examples }) => examples.length === 0));
  assert.equal(parseCrossrefJournal({
    ...crossref, title: ["Correction of reading errors in primary education: a case study"],
  }, at)?.examples.length, 1);
});

test("retractions remove matching DOIs across journal directories while keeping other articles eligible", async () => {
  const marked = "https://doi.org/10.1111/EXAMPLE%2E2026";
  const title = "Credit finance survey";
  const original = { ...open, type: "article", doi: marked, title };
  const copy = { ...crossref, title: [title] };
  const notice = { ...copy, DOI: "10.1111/notice", "update-to": [{ type: "retraction", DOI: "doi: " + doi.toUpperCase() }] };
  const flagged = { ...copy, "updated-by": [{ type: "retraction", DOI: notice.DOI }] };
  assert.deepEqual(parseOpenAlexJournal({ ...original, is_retracted: true, doi: undefined }, at)?.examples, []);
  assert.deepEqual(parseCrossrefJournal(notice, at)?.examples, []);
  assert.deepEqual(parseCrossrefJournal(flagged, at)?.examples, []);

  const search = async (works: unknown[], items: unknown[]) => {
    const requests: URL[] = [];
    const fetcher: typeof fetch = async request => {
      const url = new URL(String(request));
      requests.push(url);
      if (url.hostname === "api.openalex.org") return Response.json({ results: works });
      if (url.hostname === "api.crossref.org") return Response.json({ message: { items } });
      return Response.json({ results: [] });
    };
    const response = await discoverJournals(input, context, { signal: new AbortController().signal, fetcher });
    const openFields = requests.find(url => url.hostname === "api.openalex.org")!.searchParams.get("select")!.split(",");
    assert.ok(openFields.includes("is_retracted") && openFields.includes("doi"));
    const crossrefQuery = requests.find(url => url.hostname === "api.crossref.org")!.searchParams;
    assert.equal(crossrefQuery.get("rows"), "24");
    assert.equal(crossrefQuery.has("select"), false);
    assert.ok(requests.length <= 4);
    assert.equal(response.coverage.openalex, "searched");
    assert.equal(response.coverage.crossref, "searched");
    return response.matches;
  };

  assert.deepEqual(await search([{ ...original, is_retracted: true }], [copy]), []);
  assert.deepEqual(await search([original], [flagged]), []);
  assert.deepEqual(await search([original], [copy, notice]), []);
  // A notice can arrive without enough metadata for a journal listing.
  const valid = { ...copy, DOI: "10.1111/other", title: ["Credit finance trends"] };
  const [kept] = await search([original], [copy, valid, { "update-to": notice["update-to"] }]);
  assert.deepEqual(kept.examples.map(example => example.doi), [valid.DOI]);
  assert.equal(journalScopeEvidence(kept).url, "https://doi.org/" + valid.DOI);
  assert.equal(kept.score.articleType, 0);
  assert.equal(kept.score.typeExample, undefined);
  const [corrected] = await search([original], [{ ...copy, "updated-by": [{ type: "correction", DOI: notice.DOI }] }]);
  assert.equal(corrected.score.typeExample?.doi, doi);
});

test("directory lookup uses bounded criteria, verifies membership by ISSN and retains partial results", async () => {
  const requests: URL[] = [];
  const fetcher: typeof fetch = async (request) => {
    const url = new URL(String(request));
    requests.push(url);
    if (url.hostname === "api.openalex.org") return new Response(null, { status: 503 });
    if (url.hostname === "api.crossref.org") return Response.json({ message: { items: [crossref] } });
    if (!decodeURIComponent(url.pathname).includes("issn:")) return Response.json({ results: [] });
    return Response.json({ results: [directory, { ...directory, bibjson: { ...directory.bibjson, eissn: "0305-7410" } }] });
  };
  const result = await discoverJournals({ ...input, fees: "none", indexing: "doaj" }, context,
    { signal: new AbortController().signal, fetcher });
  assert.equal(result.version, 3);
  assert.deepEqual(result.coverage, { doaj: "searched", openalex: "unavailable", crossref: "searched" });
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].identity.provider, "doaj");
  assert.equal(result.matches[0].score.typeExample?.evidence.provider, "crossref");
  assert.equal(requests.length, 4);
  assert.ok(requests.every((url) => !decodeURIComponent(url.href).toLowerCase().includes("unpublished")));
  assert.ok(requests.some(({ pathname }) => decodeURIComponent(pathname).endsWith("issn:" + issn)));
  assert.equal(journalSearchInput.safeParse({ ...input, keywords: "one\nsecond" }).success, false);
});

test("saved abstract context ends at the next heading", () => {
  assert.equal(savedManuscriptAbstract({ type: "doc", content: [
    { type: "sectionHeading", attrs: { id: "abstract", title: "Abstract", level: 1 } },
    { type: "paragraph", content: [{ type: "text", text: "Private summary" }] },
    { type: "sectionHeading", attrs: { id: "methods", title: "Methods", level: 1 } },
    { type: "paragraph", content: [{ type: "text", text: "Methods detail" }] },
  ] }), "Private summary");
});

test("a reduced directory query can preserve useful records while reporting partial coverage", async () => {
  const attempt: string[] = [];
  const fetcher: typeof fetch = async (request) => {
    const url = new URL(String(request));
    if (url.hostname !== "doaj.org") return new Response(null, { status: 503 });
    attempt.push(decodeURIComponent(url.pathname).split("/").at(-1)!);
    return attempt.length === 1 ? new Response(null, { status: 503 }) : Response.json({ results: [directory] });
  };
  const result = await discoverJournals({ ...input, keywords: "credit finance inclusion" }, context, { signal: new AbortController().signal, fetcher });
  assert.deepEqual(attempt, ["credit OR finance OR inclusion", "credit OR finance"]);
  assert.equal(result.coverage.doaj, "partial");
  assert.equal(result.matches[0]?.title, directory.bibjson.title);
});
