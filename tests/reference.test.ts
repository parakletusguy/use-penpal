import assert from "node:assert/strict";
import test from "node:test";
import { matchesCitedSource } from "../lib/citation-audit.ts";
import { citationDraftPath, draftSchema } from "../lib/workflow.ts";
import { citationCatalog, formatCitationStyles, formatCitations } from "../lib/citations.ts";
import { citationLabels, citationPicker, referenceOrder } from "../lib/citation-labels.ts";
import { revisionLines } from "../lib/revision-model.ts";
import { assessMetadata, getWork, mergeDiscoveryRecords, normalizeDoi, resolveDoi, searchCrossref, searchWorks, toDiscoveryRecord } from "../lib/providers.ts";
import { citedSourceIds, draftInput, manualSourceInput, projectInput, searchesCrossref, searchInput, sourceTextInput, type SavedSource } from "../lib/workflow.ts";

const RETRIEVED = "2026-11-27T00:00:00.000Z";
const SOURCE_ID = "75f0ad65-c695-42dd-b36a-7847c3da2e5e";
const doi = "10.1596/978-1-4648-1897-4";
const title = "The Global Findex Database 2021: Financial Inclusion, Digital Payments, and Resilience in the Age of COVID-19";
const raw = {
  id: "https://openalex.org/W123",
  display_name: title,
  doi: "https://doi.org/" + doi.toUpperCase(),
  authorships: [{ author: { display_name: "Aslı Demirgüç-Kunt" } }],
  publication_year: 2022,
  abstract_inverted_index: { access: [2], financial: [1], Tracks: [0] },
};
const crossref = {
  DOI: doi, title: [title], type: "book", publisher: "World Bank",
  published: { "date-parts": [[2022]] },
  author: [
    { given: "Asli", family: "Demirgüç-Kunt" }, { given: "Leora", family: "Klapper" },
    { given: "Dorothe", family: "Singer" }, { given: "Saniya", family: "Ansar" },
  ],
};
const record = toDiscoveryRecord(raw, RETRIEVED)!;

test("an upgraded DOI opens Write with the intended source selected even when a newer title looks identical", () => {
  const otherId = "d653f256-7fda-4c36-863d-eec052b4cf83";
  const sources = [otherId, SOURCE_ID].map((id, i): SavedSource => {
    const row = { ...record, doi: i ? doi : "10.1234/other" };
    const { reference } = assessMetadata(row, { ...crossref, DOI: row.doi });
    assert.ok(reference);
    return { ...row, id, verification: "verified", reference, verifiedAt: RETRIEVED };
  });
  const href = citationDraftPath("project", SOURCE_ID);
  assert.equal(href, "/app/projects/project?view=write&source=" + SOURCE_ID);
  const target = new URL(href, "https://example.test").searchParams.get("source");
  const catalog = citationCatalog(sources);
  for (const style of ["apa", "harvard1"] as const) {
    const items = citationLabels(catalog[style], []);
    assert.equal(items[0].title, items[1].title);
    assert.equal(items[0].inline, items[1].inline);
    const selected = citationPicker(items, target);
    assert.equal(selected.chosen, SOURCE_ID);
    assert.equal(selected.items[0].id, SOURCE_ID);
    assert.equal(selected.unavailable, false);
    assert.equal(citationPicker(items).chosen, otherId);
    assert.equal(citationPicker(items, target, { requested: target, id: otherId }).chosen, otherId);
    assert.equal(citationPicker(items, target, { requested: otherId, id: otherId }).chosen, SOURCE_ID);
    assert.deepEqual(sources.filter((item) => matchesCitedSource(item, "https://doi.org/" + doi)).map((item) => item.id), [SOURCE_ID]);
    assert.deepEqual(items.map((item) => item.id), [otherId, SOURCE_ID]);
  }
});

test("a missing or ineligible handoff never falls back to another reference", () => {
  const manual: SavedSource = { ...record, id: SOURCE_ID, provider: "manual", manualType: "book",
    doi: null, workId: null, verification: "unresolved", reference: null, verifiedAt: null };
  const disputed: SavedSource = { ...record, id: "d653f256-7fda-4c36-863d-eec052b4cf83",
    verification: "conflict", reference: null, verifiedAt: null };
  const items = citationCatalog([manual, disputed]).apa;
  assert.equal(items.length, 1);
  assert.equal(citationPicker(items, SOURCE_ID).target?.status, "user-supplied");
  for (const requested of [null, "not-in-this-project", disputed.id]) {
    assert.equal(citationPicker(items, requested).chosen, undefined);
    assert.equal(citationPicker(items, requested).unavailable, true);
    assert.equal(citationPicker(items, requested, { requested, id: manual.id }).chosen, manual.id);
  }
});

test("subject and author affiliation filters use OpenAlex vocabulary and preserve narrower results", async (t) => {
  const input = { action: "search", query: "financial inclusion", year: "2020", access: "all",
    publication: "article", includeCrossref: true } as const;
  const parsed = searchInput.parse({ ...input, subject: "2", affiliationCountry: "ng" });
  assert.equal(parsed.affiliationCountry, "NG");
  assert.equal(searchInput.safeParse({ ...input, subject: "25" }).success, false);
  assert.equal(searchInput.safeParse({ ...input, affiliationCountry: "ZZ" }).success, false);
  assert.equal(searchInput.safeParse({ ...input, affiliationCountry: "ng|gb" }).success, false);
  assert.equal(searchesCrossref(input), true);
  assert.equal(searchesCrossref({ ...input, subject: "2" }), false);
  assert.equal(searchesCrossref({ ...input, affiliationCountry: "NG" }), false);

  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.hostname, "api.openalex.org");
    assert.equal(url.searchParams.get("search"), "financial inclusion");
    assert.equal(url.searchParams.get("filter"), "from_publication_date:2020-01-01,type:article,topics.domain.id:2,authorships.countries:NG");
    return Response.json({ results: [raw] });
  });
  assert.deepEqual((await searchWorks(parsed)).map(({ workId }) => workId), ["W123"]);
});

test("source text requires provenance and an explicit rights attestation", () => {
  const input = {
    id: SOURCE_ID, kind: "full-text", locator: "Original document", body: "Summary\r\nSecond line.",
    origin: { kind: "text-file", fileName: "source.TXT" }, originUrl: "https://example.org/report",
    rightsBasis: "licence", rightsNote: "CC BY 4.0", attestation: "source-text-v1",
  };
  assert.equal(sourceTextInput.parse(input).body, "Summary\nSecond line.");
  assert.equal(sourceTextInput.safeParse({ ...input, attestation: false }).success, false);
  assert.equal(sourceTextInput.safeParse({ ...input, rightsNote: null }).success, false);
  assert.equal(sourceTextInput.safeParse({ ...input, origin: { kind: "text-file", fileName: "../source.txt" } }).success, false);
  assert.equal(sourceTextInput.safeParse({ ...input, originUrl: "javascript:alert(1)" }).success, false);
  assert.equal(sourceTextInput.safeParse({ ...input, body: "invalid\0text" }).success, false);
  assert.equal(sourceTextInput.safeParse({ ...input, body: "x".repeat(100_001) }).success, false);
});

test("Crossref discovery preserves bibliographic provenance while merging exact DOI matches", async (t) => {
  const input = { action: "search", query: "financial inclusion", year: "2020", access: "all", publication: "book" } as const;
  assert.equal(searchInput.parse(input).includeCrossref, undefined);
  assert.equal(searchInput.safeParse({ ...input, includeCrossref: "yes" }).success, false);
  const crossrefOnly = "10.1234/crossref-only";
  const replies = [
    Response.json({ message: { items: [
      { ...crossref, DOI: doi.toUpperCase(), title: ["Conflicting title from Crossref"], abstract: "Publisher abstract" },
      { ...crossref, DOI: crossrefOnly, title: ["Crossref-only record"] },
    ] } }),
    Response.json({ message: { items: [] } }),
    Response.json({ message: { items: [{}] } }),
    new Response(null, { status: 429 }),
  ];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.hostname, "api.crossref.org");
    assert.equal(url.pathname, "/works");
    assert.equal(url.searchParams.get("query.bibliographic"), input.query);
    assert.equal(url.searchParams.get("filter"), "from-pub-date:2020-01-01,type:book,type:monograph,type:edited-book,type:reference-book");
    assert.equal(url.searchParams.get("select")?.includes("abstract"), false);
    return replies.shift();
  });
  const statuses: number[] = [];
  const results = await searchCrossref(input, undefined, (status) => statuses.push(status));
  const [merged, exclusive] = mergeDiscoveryRecords([record], results);
  assert.equal(merged.title, record.title);
  assert.equal(merged.abstract, record.abstract);
  assert.equal(merged.crossrefMatch?.title, "Conflicting title from Crossref");
  assert.equal(merged.crossrefMatch?.url, "https://doi.org/" + doi);
  assert.equal(exclusive.provider, "crossref");
  assert.equal(exclusive.doi, crossrefOnly);
  assert.equal(exclusive.abstract, null);
  assert.equal(exclusive.publication, "World Bank");
  assert.deepEqual(await searchCrossref(input), []);
  await assert.rejects(searchCrossref(input), /no readable search records/);
  await assert.rejects(searchCrossref(input, undefined, (status) => statuses.push(status)), /request failed/);
  assert.deepEqual(statuses, [200, 429]);
});

test("normalizes DOI and reconstructs an abstract in its original order", () => {
  assert.equal(normalizeDoi(raw.doi), doi);
  assert.equal(normalizeDoi("https://doi.org/10.1596%2F978-1-4648-1897-4?tracked=1"), doi);
  assert.equal(normalizeDoi("https://doi.org/10.1596/%2e%2e/metadata"), null);
  assert.equal(normalizeDoi("https://example.com/10.1596/978-1-4648-1897-4"), null);
  assert.equal(record.abstract, "Tracks financial access");
  assert.equal(toDiscoveryRecord({ ...raw, abstract_inverted_index: null }, RETRIEVED)?.abstract, null);
  assert.equal(toDiscoveryRecord({ ...raw, id: "https://example.com/W123" }, RETRIEVED), null);
});

test("DOI resolution requires corroboration and preserves partial provider coverage", async (t) => {
  const missing = () => new Response(null, { status: 404 });
  const unavailable = () => new Response(null, { status: 503 });
  let openAlex = () => Response.json(raw);
  let crossrefResponse = () => Response.json({ message: crossref });
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.hostname === "api.openalex.org") {
      assert.equal(url.pathname, "/works/doi:" + doi);
      return openAlex();
    }
    assert.equal(url.hostname, "api.crossref.org");
    assert.equal(url.pathname, "/works/" + doi);
    return crossrefResponse();
  });
  const matching = await resolveDoi(doi);
  assert.equal(matching?.record.workId, "W123");
  assert.equal(matching?.verification.status, "verified");

  crossrefResponse = () => Response.json({ message: { ...crossref, title: ["Different work"] } });
  assert.equal((await resolveDoi(doi))?.verification.status, "conflict");
  crossrefResponse = unavailable;
  assert.equal((await resolveDoi(doi))?.verification.status, "unavailable");

  crossrefResponse = () => Response.json({ message: crossref });
  openAlex = missing;
  const fallback = await resolveDoi(doi);
  assert.equal(fallback?.record.provider, "crossref");
  assert.equal(fallback?.record.workId, null);
  assert.equal(fallback?.record.abstract, null);
  assert.equal(fallback?.record.url, "https://doi.org/" + doi);
  assert.deepEqual(fallback?.verification, { status: "unresolved", reference: null });
  openAlex = unavailable;
  assert.equal((await resolveDoi(doi))?.verification.status, "unavailable");

  crossrefResponse = missing;
  await assert.rejects(resolveDoi(doi), /could not resolve/i);
  openAlex = missing;
  assert.equal(await resolveDoi(doi), null);
});

test("discovery only reports an empty result for a valid empty provider response", async (t) => {
  const search = { action: "search", query: "financial inclusion", year: "2020", access: "abstract", publication: "book" } as const;
  const replies = [
    Response.json({ results: [] }, { headers: { "X-RateLimit-Credits-Used": "12" } }),
    Response.json({ results: [raw, { display_name: "Missing a work ID" }] }),
    Response.json({ results: [{ display_name: "Missing a work ID" }] }),
    Response.json({ error: "Unexpected shape" }),
    new Response(null, { status: 404, headers: { "X-RateLimit-Credits-Used": "invalid" } }),
  ];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.hostname, "api.openalex.org");
    assert.equal(url.searchParams.get("search"), search.query);
    assert.equal(url.searchParams.get("filter"), "from_publication_date:2020-01-01,has_abstract:true,type:book");
    return replies.shift();
  });
  const reported: unknown[] = [];
  assert.deepEqual(await searchWorks(search, undefined, (usage) => reported.push(usage)), []);
  assert.equal((await searchWorks(search))[0]?.workId, "W123");
  await assert.rejects(searchWorks(search), /no readable search records/i);
  await assert.rejects(searchWorks(search), /invalid search response/i);
  await assert.rejects(searchWorks(search, undefined, (usage) => reported.push(usage)), /invalid search response/i);
  assert.deepEqual(reported, [{ httpStatus: 200, credits: 12 }, { httpStatus: 404, credits: null }]);
});

test("a second published DOI at the same OpenAlex venue preserves the requested Crossref citation", async (t) => {
  const requestedDoi = "10.1234/published-copy";
  const venue = { id: "https://openalex.org/S1" };
  const location = { doi: `https://doi.org/${requestedDoi}`, version: "publishedVersion", source: venue };
  let requestedLocation = location;
  let depositedTitle = title;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.hostname === "api.crossref.org") {
      assert.equal(url.pathname, "/works/" + requestedDoi);
      return Response.json({ message: { ...crossref, DOI: requestedDoi, title: [depositedTitle] } });
    }
    assert.equal(url.pathname, "/works/doi:" + requestedDoi);
    assert.ok(url.searchParams.get("select")?.split(",").includes("locations"));
    return Response.json({ ...raw, is_retracted: true,
      locations: [{ doi: raw.doi, version: "publishedVersion", source: venue }, requestedLocation] });
  });
  const resolved = await resolveDoi(requestedDoi);
  assert.equal(resolved?.record.workId, "W123");
  assert.equal(resolved?.record.doi, requestedDoi);
  assert.equal(resolved?.verification.status, "verified");
  assert.equal(resolved?.verification.reference?.DOI, requestedDoi);
  assert.equal(resolved?.record.abstract, null);
  assert.equal(resolved?.record.publicationStatus?.openAlex, undefined);

  for (const candidate of [
    { ...location, version: "submittedVersion" },
    { ...location, source: { id: "https://openalex.org/S2" } },
    { ...location, doi: "10.1234/different-copy" },
  ]) {
    requestedLocation = candidate;
    assert.equal((await resolveDoi(requestedDoi))?.verification.status, "conflict");
  }
  requestedLocation = location;
  depositedTitle = "Different publication from the same journal";
  assert.equal((await resolveDoi(requestedDoi))?.verification.status, "conflict");
});

test("only matching provider-backed metadata produces a citation option", () => {
  const verified = assessMetadata(record, crossref);
  assert.equal(verified.status, "verified");
  assert.equal(assessMetadata(record, { ...crossref, title: ["Different work"] }).status, "conflict");
  assert.equal(assessMetadata(record, { ...crossref, author: [{ family: "Different" }] }).status, "conflict");
  assert.equal(assessMetadata(record, { ...crossref, published: { "date-parts": [[2024]] } }).status, "conflict");
  assert.equal(assessMetadata({ ...record, doi: null }, crossref).status, "unresolved");
  const [option] = formatCitations([{ ...record, id: SOURCE_ID, verification: "verified",
    reference: verified.reference, verifiedAt: RETRIEVED }]);
  assert.equal(option.inline, "(Demirgüç-Kunt et al., 2022)");
  assert.match(option.bibliography, /10\.1596\/978-1-4648-1897-4/);
  assert.deepEqual(formatCitations([{ ...record, id: SOURCE_ID, verification: "conflict",
    reference: null, verifiedAt: null }]), []);
});

const article = {
  DOI: "10.1234/fixture.hills", type: "journal-article", title: ["Measuring hills"],
  author: [{ given: "Maya T.", family: "Perrin", suffix: "Jr." }],
  published: { "date-parts": [[2025]] }, "container-title": ["Example River Journal"],
  volume: "7", issue: "2", "article-number": "e00642",
};
const hills = { ...record, doi: article.DOI, title: article.title[0], authors: ["Maya T. Perrin"], year: 2025 };

test("a work lookup never substitutes a different OpenAlex result", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json(raw));
  assert.equal((await getWork("W123"))?.workId, "W123");
  assert.equal(await getWork("W456"), null);
});

test("author comparison accepts initials and reversed names but blocks contradictory names in publication order", () => {
  for (const name of ["M. Perrin", "Perrin, Maya", "M. T. Perrin Jr.", "Perrin, M. T.", "Maya Thomas Perrin"]) {
    assert.equal(assessMetadata({ ...hills, authors: [name] }, article).status, "verified", name);
  }
  for (const name of ["Miles Perrin", "Sam Perrin", "J. Perrin", "Maya R. Perrin", "Maya Perrin Sr."]) {
    assert.deepEqual(assessMetadata({ ...hills, authors: [name] }, article), { status: "conflict", reference: null }, name);
  }
  const coauthors = { ...article, author: [...article.author, { name: "Hill Research Group" }, { family: "Osei", given: "Abena" }] };
  assert.equal(assessMetadata({ ...hills, authors: ["M. Perrin", "Hill Research Group", "A. Osei"] }, coauthors).status, "verified");
  assert.equal(assessMetadata({ ...hills, authors: ["M. Perrin", "A. Osei", "Hill Research Group"] }, coauthors).status, "conflict");
});

test("citation verification compares the credited OpenAlex byline with the publisher deposit", async (t) => {
  let byline = "Perrin, Maya T.";
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.hostname === "api.crossref.org") return Response.json({ message: article });
    return Response.json({ ...raw, display_name: hills.title, doi: hills.doi, publication_year: hills.year,
      authorships: [{ raw_author_name: byline, author: { display_name: "Maya T. Vale" } }] });
  });
  const resolved = await resolveDoi(article.DOI);
  assert.deepEqual(resolved?.record.authors, ["Perrin, Maya T."]);
  assert.equal(resolved?.verification.status, "verified");
  assert.equal(resolved?.verification.reference?.author[0].family, "Perrin");

  byline = "Avery Dorn";
  const profileMatch = await getWork("W123");
  assert.deepEqual(profileMatch?.authors, ["Avery Dorn"]);
  assert.equal(assessMetadata(profileMatch!, { ...article, author: [{ given: "Maya", family: "Vale" }] }).status, "conflict");

  byline = "  ";
  assert.deepEqual((await getWork("W123"))?.authors, ["Maya T. Vale"]);
});

test("OpenAlex marks provider-truncated search bylines as incomplete", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.ok(url.searchParams.get("select")?.split(",").includes("is_authors_truncated"));
    return Response.json({ results: [{ ...raw, is_authors_truncated: true }, raw] });
  });
  const search = { action: "search", query: "financial inclusion", year: "all", access: "all", publication: "all" } as const;
  const [partial, complete] = await searchWorks(search);
  assert.equal(partial.incompleteAuthors, true);
  assert.equal(assessMetadata(partial, crossref).status, "unresolved");
  assert.equal(complete.incompleteAuthors, undefined);
});

test("empty normalized titles and incomplete author metadata cannot verify a citation", () => {
  assert.equal(assessMetadata({ ...hills, title: "!!!" }, { ...article, title: ["???"] }).status, "unresolved");
  assert.equal(assessMetadata(hills, { ...article, author: [{}, ...article.author] }).status, "unresolved");
  const incomplete = toDiscoveryRecord({ ...raw, authorships: [{}, ...raw.authorships] }, RETRIEVED)!;
  assert.equal(assessMetadata(incomplete, crossref).status, "unresolved");
  assert.equal(assessMetadata({ ...hills, authors: ["..."] }, { ...article, author: [{ name: "?" }] }).status, "unresolved");
});

test("DOI entry and a discovery save complete a first-page-only journal reference in both styles", async (t) => {
  const journal = { ...article, "article-number": undefined, page: "488" };
  const work = { ...raw, display_name: hills.title, doi: hills.doi, publication_year: hills.year,
    authorships: [{ raw_author_name: hills.authors[0] }],
    biblio: { volume: "7", issue: "2", first_page: "488", last_page: "500" } };
  const selections: string[][] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.hostname === "api.crossref.org") return Response.json({ message: journal });
    selections.push((url.searchParams.get("select") ?? "").split(","));
    return Response.json(work);
  });
  const direct = await resolveDoi(article.DOI);
  const discovered = await getWork("W123");
  assert.ok(direct && discovered);
  for (const result of [direct.verification, assessMetadata(discovered, journal)]) {
    assert.equal(result.status, "verified");
    assert.equal(result.reference?.page, "488-500");
    const styles = formatCitationStyles([{ ...discovered, id: SOURCE_ID, verification: result.status,
      reference: result.reference, verifiedAt: RETRIEVED }]);
    for (const [option] of Object.values(styles)) assert.match(option.bibliography, /488[–-]500/);
  }
  assert.equal(selections.length, 2);
  for (const selection of selections) assert.ok(selection.includes("biblio"));
});

test("page completion cannot replace a range, infer an article number or cross publication boundaries", () => {
  const journal = { ...crossref, type: "journal-article", volume: "7", issue: "2", page: "488" };
  const biblio = { volume: "7", issue: "2", first_page: "488", last_page: "500" };
  const work = toDiscoveryRecord({ ...raw, biblio }, RETRIEVED)!;
  for (const change of [{ last_page: "487" }, { last_page: "488" }, { last_page: null },
    { last_page: "500A" }, { last_page: "500-503" }, { first_page: "487" }, { volume: "8" }, { issue: null }]) {
    const candidate = toDiscoveryRecord({ ...raw, biblio: { ...biblio, ...change } }, RETRIEVED)!;
    assert.equal(assessMetadata(candidate, journal).reference?.page, "488");
  }
  for (const change of [{ type: "book" }, { "article-number": "123" }, { issue: "3" }, { volume: undefined }]) {
    assert.equal(assessMetadata(work, { ...journal, ...change }).reference?.page, "488");
  }
  const alternate = "10.1234/other";
  assert.equal(assessMetadata({ ...work, doi: alternate }, { ...journal, DOI: alternate }).reference?.page, "488");
  assert.equal(assessMetadata(work, { ...journal, page: "488-501" }).reference?.page, "488-501");
  assert.equal(assessMetadata(work, { ...journal, page: undefined }).reference?.page, undefined);
  assert.equal(assessMetadata(work, { ...journal, title: ["Other work"] }).reference, null);
});

test("APA and Harvard retain suffixes and article numbers without labelling them as page ranges", () => {
  function render(fields: Record<string, string>) {
    const { status, reference } = assessMetadata(hills, { ...article, ...fields });
    assert.equal(status, "verified");
    assert.equal(reference?.author[0].suffix, "Jr.");
    return formatCitationStyles([{ ...hills, id: SOURCE_ID, verification: status, reference, verifiedAt: RETRIEVED }]);
  }
  for (const styles of [render({}), render({ page: "e00642" })]) {
    for (const [option] of Object.values(styles)) {
      assert.match(option.bibliography, /Perrin, .*Jr\./);
      assert.match(option.bibliography, /7\(2\), Article e00642\./);
      assert.equal(option.bibliography.split("e00642").length, 2);
      assert.match(option.inline, /Perrin, 2025/);
    }
  }
  for (const [option] of Object.values(render({ page: "38-46" }))) {
    assert.match(option.bibliography, /38[–-]46/);
    assert.doesNotMatch(option.bibliography, /Article e00642/);
  }
});

test("manual references keep their provenance and format with or without optional metadata", () => {
  const form = {
    action: "save-manual", title: "  Community finance survey  ", authors: ["Example, Ada", "Research Council"],
    manualType: "report", year: 2024, publication: "Research Institute", url: "https://example.org/report",
  };
  const input = manualSourceInput.parse(form);
  assert.equal(input.title, "Community finance survey");
  assert.equal(manualSourceInput.safeParse({ ...form, url: "javascript:alert(1)" }).success, false);
  assert.equal(manualSourceInput.safeParse({ ...form, url: "https://user:password@example.org/" }).success, false);
  assert.equal(manualSourceInput.safeParse({ ...form, verification: "verified" }).success, false);
  const manual: SavedSource = {
    ...input, provider: "manual", id: SOURCE_ID, workId: null, doi: null, abstract: null,
    retrievedAt: RETRIEVED, verification: "unresolved", reference: null, verifiedAt: null,
  };
  const [complete] = formatCitations([manual]);
  assert.equal(complete.id, SOURCE_ID);
  assert.equal(complete.status, "user-supplied");
  assert.match(complete.inline, /Example & Research Council, 2024/);
  assert.match(complete.bibliography, /Research Institute/);
  assert.match(complete.bibliography, /https:\/\/example\.org\/report/);
  const [partial] = formatCitations([{ ...manual, authors: [], year: null, publication: null, url: null }]);
  assert.match(partial.inline, /Community finance survey.*n\.d\./i);
  assert.equal(formatCitations([{ ...manual, provider: "crossref" }]).length, 0);
});

test("the two named citation styles format the same stable source ID", () => {
  const verified = assessMetadata(record, { ...crossref, author: crossref.author.slice(0, 2) });
  const saved: SavedSource = { ...record, id: SOURCE_ID, verification: "verified",
    reference: verified.reference, verifiedAt: RETRIEVED };
  const { apa: [apa], harvard1: [harvard] } = formatCitationStyles([saved]);
  assert.equal(apa.id, SOURCE_ID);
  assert.equal(harvard.id, SOURCE_ID);
  assert.match(apa.inline, /Demirgüç-Kunt & Klapper, 2022/);
  assert.match(harvard.inline, /Demirgüç-Kunt and Klapper, 2022/);
  assert.match(apa.bibliography, /https:\/\/doi\.org\//);
  assert.match(harvard.bibliography, /Available at: https:\/\/doi\.org\//);

  const project = { id: SOURCE_ID, title: "Research", pathway: "paper", mode: "proposal", consent: "on" };
  assert.equal(projectInput.parse(project).citation_style, "apa");
  assert.equal(projectInput.parse({ ...project, citation_style: "harvard1" }).citation_style, "harvard1");
  assert.equal(projectInput.safeParse({ ...project, citation_style: "invented" }).success, false);
});

test("same-author dates follow the cited subset, including insertion previews, undo and revision history", () => {
  const sources = ["Water (2025)", "Delta", "Alpine"].map((title, i): SavedSource => {
    const id = SOURCE_ID.slice(0, -1) + i;
    const doi = "10.1234/2025." + i;
    const row = { ...hills, title, doi };
    const { reference } = assessMetadata(row, { ...article, DOI: doi, title: [title] });
    return { ...row, id, reference, verification: "verified", verifiedAt: RETRIEVED };
  });
  const [water, delta, alpine] = sources;
  const catalog = citationCatalog(sources);
  const draft = (...ids: string[]) => draftSchema.parse({ type: "doc", content: [{ type: "paragraph",
    content: ids.map((sourceId) => ({ type: "citation", attrs: { sourceId } })) }] });
  for (const style of ["apa", "harvard1"] as const) {
    const items = catalog[style];
    const first = citationLabels(items, [water.id, water.id]);
    assert.equal(first[0].inline, "(Perrin, 2025)");
    assert.equal(first[2].inline, "(Perrin, 2025a)");
    const pair = citationLabels(items, [water.id, alpine.id]);
    assert.equal(pair[0].inline, "(Perrin, 2025b)");
    assert.equal(pair[2].inline, "(Perrin, 2025a)");
    assert.match(pair[0].bibliography, /\(2025b\).*Water \(2025\).*Article e00642.*10\.1234\/2025\.0/);
    const used = formatCitations([alpine, water], style).sort(referenceOrder);
    assert.deepEqual(used.map((item) => item.bibliography), [pair[2].bibliography, pair[0].bibliography]);
    assert.equal(citationLabels(items, [alpine.id, water.id, delta.id])[0].inline, "(Perrin, 2025c)");
    assert.equal(citationLabels(items, [water.id])[0].inline, "(Perrin, 2025)");
    assert.deepEqual(revisionLines(draft(water.id), items), ["(Perrin, 2025)"]);
    assert.deepEqual(revisionLines(draft(water.id, alpine.id), items), ["(Perrin, 2025b)(Perrin, 2025a)"]);
  }
});

test("undated manual references keep their provenance and date separators in both styles", () => {
  const manual = ["Alpha", "Beta"].map((title, i): SavedSource => ({
    ...record, id: SOURCE_ID.slice(0, -1) + i, title, authors: ["Survey Office"], provider: "manual",
    workId: null, doi: null, year: null, manualType: "report", verification: "unresolved", reference: null, verifiedAt: null,
  }));
  const { apa, harvard1 } = formatCitationStyles(manual);
  assert.equal(apa[0].inline, "(Survey Office, n.d.-a)");
  assert.equal(harvard1[1].inline, "(Survey Office, no date b)");
  assert.match(harvard1[1].bibliography, /\(no date b\)/);
  assert.ok([...apa, ...harvard1].every((item) => item.status === "user-supplied"));
});

test("drafts retain a unique list of stable citation IDs and reject arbitrary nodes", () => {
  const citation = { type: "citation", attrs: { sourceId: SOURCE_ID } };
  const payload = {
    version: 0,
    document: { type: "doc", content: [{ type: "paragraph", content: [citation, citation] }] },
  };
  assert.deepEqual(citedSourceIds(draftInput.parse(payload).document), [SOURCE_ID]);
  payload.document.content[0].content.push({ type: "image", attrs: { sourceId: SOURCE_ID } });
  assert.equal(draftInput.safeParse(payload).success, false);
});
