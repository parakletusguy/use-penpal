import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createServer, request as sendRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { startEmailCodeSite } from "./support/email-code-site.mjs";
import { fixtureProviderDelayMs, measureResearchPerformance } from "./support/research-performance.mjs";

const previewOrigin = process.env.PENPAL_TEST_PREVIEW_ORIGIN;
const inboxOrigin = process.env.PENPAL_TEST_INBOX_ORIGIN;
const authOrigin = process.env.PENPAL_TEST_AUTH_ORIGIN;
const databaseOrigin = process.env.PENPAL_TEST_DATABASE_ORIGIN;
const productionOrigin = "https://production.penpal.example.test";
const doi = "10.1234/penpal-ci-citation";
const sourceTitle = "Household flood protection and recovery";
const workId = "W40001";

function fixtureRoleKey(role) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({ role, exp: Math.floor(Date.now() / 1000) + 600 });
  const signature = createHmac("sha256", process.env.PENPAL_TEST_JWT_SECRET)
    .update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function useProviderFixtures(t) {
  const originalFetch = globalThis.fetch;
  const searches = [];
  const work = {
    id: `https://openalex.org/${workId}`, display_name: sourceTitle,
    doi: `https://doi.org/${doi}`, publication_year: 2024,
    authorships: [{ author: { display_name: "Ada Example" } }],
    primary_location: { source: { display_name: "Example Research Review" } },
    abstract_inverted_index: { Households: [0], reported: [1], recovery: [2] }, is_retracted: false,
  };
  const reference = {
    DOI: doi, title: [sourceTitle], author: [{ given: "Ada", family: "Example" }],
    published: { "date-parts": [[2024]] }, "container-title": ["Example Research Review"], type: "journal-article",
  };
  globalThis.fetch = async (input, options) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname === "api.openalex.org") {
      if (url.pathname === "/works") {
        searches.push({ provider: "openalex", filter: url.searchParams.get("filter") });
        await delay(fixtureProviderDelayMs);
        return Response.json({ results: [work] });
      }
      if (url.pathname === `/works/${workId}`) return Response.json(work);
      throw new Error("Unexpected OpenAlex request in the CI fixture");
    }
    if (url.hostname === "api.crossref.org") {
      if (url.pathname === "/works") {
        searches.push({ provider: "crossref", filter: url.searchParams.get("filter") });
        return Response.json({ message: { items: [reference] } });
      }
      if (url.pathname === `/works/${doi}`) return Response.json({ message: reference });
      throw new Error("Unexpected Crossref request in the CI fixture");
    }
    return originalFetch(input, options);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  return searches;
}

function createSupabaseGateway(captureUser) {
  return createServer((request, response) => {
    const incoming = new URL(request.url, "http://127.0.0.1");
    const auth = incoming.pathname.startsWith("/auth/v1/");
    if (!auth && !incoming.pathname.startsWith("/rest/v1/")) return response.writeHead(404).end();
    if (incoming.pathname === "/auth/v1/user") {
      captureUser(request.headers.authorization);
    }
    const target = new URL(auth ? authOrigin : databaseOrigin);
    target.pathname = incoming.pathname.slice((auth ? "/auth/v1" : "/rest/v1").length);
    target.search = incoming.search;
    const forward = sendRequest(target, {
      method: request.method, headers: { ...request.headers, host: target.host },
    }, (upstream) => {
      response.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(response);
    });
    forward.on("error", () => response.writeHead(502).end());
    request.pipe(forward);
  });
}

async function readMessage(email, seen) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const index = await fetch(inboxOrigin + "/api/v1/messages", { signal: AbortSignal.timeout(2000) });
    assert.equal(index.status, 200, "Fixture inbox is reachable");
    const { messages } = await index.json();
    const message = messages?.find(({ ID, To }) => !seen.has(ID) && To.some(({ Address }) => Address === email));
    if (message) {
      seen.add(message.ID);
      const emailResponse = await fetch(inboxOrigin + "/api/v1/message/" + message.ID, { signal: AbortSignal.timeout(2000) });
      assert.equal(emailResponse.status, 200, "Fixture inbox returned the email body");
      return (await emailResponse.json()).HTML;
    }
    await delay(150);
  }
  assert.fail("Supabase Auth email did not arrive in the fixture inbox");
}

async function createResearchProject(client, title, { pathway = "undergraduate", mode = "proposal" } = {}) {
  const newProject = await client.request("/app/new");
  const id = newProject.html.match(/<input\b(?=[^>]*\bname="id")(?=[^>]*\bvalue="([a-f0-9-]{36})")[^>]*>/)?.[1];
  assert.ok(id, "Project form generated a project ID");
  const created = await client.submit(newProject, { id, title, pathway, mode, consent: "on" },
    { path: "/app/new", field: "id" });
  assert.equal(created.status, 303);
  assert.equal(created.location, `/app/projects/${id}`);
  return id;
}

test("preview email codes open the workspace and authenticated researchers can save a verified citation", { timeout: 120_000 }, async (t) => {
  assert.ok(authOrigin && inboxOrigin && previewOrigin && databaseOrigin && process.env.PENPAL_TEST_JWT_SECRET,
    "Run tests/fixtures/supabase-auth/run.sh");
  const providerSearches = useProviderFixtures(t);
  process.env.SUPABASE_SECRET_KEY = fixtureRoleKey("service_role");
  let userAuthorization;
  const gateway = createSupabaseGateway((value) => { userAuthorization = value; });
  const site = await startEmailCodeSite(t, gateway, {
    appUrl: previewOrigin, publishableKey: fixtureRoleKey("anon"),
  });
  const { request } = site;
  const email = "researcher@penpal.example.test";
  const seen = new Set();

  async function signIn(address, heading, client = site) {
    const { clearSession, request, submit } = client;
    clearSession();
    assert.equal((await request("/app")).location, "/login");
    const page = await submit(await request("/login"), { email: address });
    assert.equal(page.status, 200);
    assert.ok(page.html.includes("one-time-code"), "PenPal offers the code field");
    const body = await readMessage(address, seen);
    assert.ok(body.includes(heading), "Supabase used the expected preview email template");
    assert.ok(!/\bhref\s*=/i.test(body), "Preview email has no clickable sign-in link");
    const code = body.match(/>(\d{6})<\/span>/)?.[1];
    assert.ok(code, "Mailpit received a six-digit code from Supabase Auth");
    const accepted = await submit(page, { email: address, intent: "verify", code });
    assert.equal(accepted.status, 303);
    assert.equal(accepted.location, "/app");
    for (const visit of ["initial visit", "reload"]) {
      const workspace = await request("/app");
      assert.equal(workspace.status, 200);
      assert.ok(workspace.html.includes("Your projects"), "Signed-in workspace opens on " + visit);
    }
  }

  for (const heading of ["Confirm your PenPal email address", "Your PenPal sign-in code"]) {
    await signIn(email, heading);
    await delay(1100);
  }

  for (const [recipient, heading] of [[email, "Existing sign-in link"],
    ["new-researcher@penpal.example.test", "Existing confirmation link"]]) {
    const endpoint = new URL("/otp", authOrigin);
    endpoint.searchParams.set("redirect_to", productionOrigin + "/auth/callback");
    const result = await fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: recipient, create_user: true }),
    });
    assert.equal(result.status, 200, "Supabase accepted the reference production email request");
    const body = await readMessage(recipient, seen);
    assert.ok(body.includes(heading) && /href="http:\/\/auth:9999\/verify\?/.test(body), "Original link template is preserved");
    assert.ok(!/>\d{6}<\/span>/.test(body), "Production fixture email continued to render as a link");
  }

  async function select(table, query, authorization = userAuthorization) {
    return fetch(`${databaseOrigin}/${table}?${query}`, { headers: authorization ? { Authorization: authorization } : {} });
  }

  const projectTitle = "Household flood protection capstone";
  const id = await createResearchProject(site, projectTitle);
  const projectPath = `/app/projects/${id}`;
  assert.ok((await request(projectPath)).html.includes(projectTitle));

  const jobId = randomUUID();
  const projectApi = `/api/projects/${id}`;
  const search = {
    action: "search", query: "household flood protection", year: "all", access: "all", publication: "all", includeCrossref: true,
  };
  const jobApi = `/api/jobs/${jobId}`;
  async function discover(id, input) {
    const started = await request(`${projectApi}/discovery`, { id, search: input });
    assert.equal(started.status, 202, started.html);
    let job = JSON.parse(started.html).job;
    for (let attempt = 0; attempt < 30 && ["queued", "running"].includes(job.status); attempt++) {
      await delay(150);
      const checked = await request(`/api/jobs/${id}`);
      assert.equal(checked.status, 200, checked.html);
      job = JSON.parse(checked.html).job;
    }
    assert.equal(job.status, "succeeded");
    assert.deepEqual(job.results.map(({ title }) => title), [sourceTitle]);
    return job;
  }
  const job = await discover(jobId, search);
  assert.deepEqual(job.coverage, { openalex: "searched", crossref: "searched" });

  const save = { action: "save", workId: job.results[0].workId };
  const saved = await request(projectApi, save);
  assert.equal(saved.status, 200, saved.html);
  const { source } = JSON.parse(saved.html);
  assert.equal(source.verification, "verified");
  assert.equal(source.doi, doi);
  const repeated = await request(projectApi, save);
  assert.equal(JSON.parse(repeated.html).source.id, source.id);

  const record = await select("research_projects", `id=eq.${id}&select=draft,draft_version`);
  assert.equal(record.status, 200);
  const [{ draft, draft_version: version }] = await record.json();
  const paragraph = draft.content.find(({ type }) => type === "paragraph");
  assert.ok(paragraph, "New project contains a writable paragraph");
  paragraph.content = [{ type: "text", text: "The study reported protective measures " },
    { type: "citation", attrs: { sourceId: source.id } }];
  const revision = await request(projectApi, { document: draft, version, operationId: randomUUID(), origin: "autosave" }, "PATCH");
  assert.equal(revision.status, 200, revision.html);
  assert.equal(JSON.parse(revision.html).version, version + 1);
  const writing = await request(`${projectPath}?view=write`);
  assert.equal(writing.status, 200);
  assert.ok(writing.html.includes("Cited references") && writing.html.includes("Example, A."), "Reload shows the verified bibliography");
  const sourcePage = await request(`${projectPath}?view=literature&source=${source.id}`);
  assert.equal(sourcePage.status, 200);
  assert.ok(sourcePage.html.includes(sourceTitle));

  const scopedId = randomUUID();
  const selectedScope = { ...search, subject: "2", affiliationCountry: "ng" };
  const requestsBefore = providerSearches.length;
  const scoped = await discover(scopedId, selectedScope);
  assert.deepEqual(scoped.coverage, { openalex: "searched", crossref: "not-selected" });
  assert.deepEqual(providerSearches.slice(requestsBefore), [{ provider: "openalex", filter: "topics.domain.id:2,authorships.countries:NG" }]);
  const restoredSearch = await request(`${projectApi}/discovery`);
  assert.equal(restoredSearch.status, 200);
  assert.deepEqual(JSON.parse(restoredSearch.html).job.input, { ...selectedScope, affiliationCountry: "NG" });
  const conflict = await request(`${projectApi}/discovery`, { id: scopedId, search: { ...selectedScope, affiliationCountry: "GH" } });
  assert.equal(conflict.status, 409, "A reused job ID cannot change its affiliation filter");

  await t.test("saved causal wording controls review and verified-ready export", async () => {
    const manuscriptId = await createResearchProject(site, "Neighbourhood bus timetable study", { pathway: "paper", mode: "completed" });
    const api = `/api/projects/${manuscriptId}`;
    const heading = (id, title) => ({ type: "sectionHeading", attrs: { id, title, level: 1 } });
    const paragraph = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });
    async function save(conclusion, version) {
      const document = { type: "doc", content: [
        heading("introduction", "Introduction"), paragraph("The study examined waiting times for local bus services."),
        heading("methods", "Methods"), paragraph("We compared timetable records and observations across two months."),
        heading("discussion", "Discussion"), paragraph(conclusion),
        heading("limits", "Limitations"), paragraph("Observation was limited to a single route."),
      ] };
      const response = await request(api, { document, version, operationId: randomUUID(), origin: "autosave" }, "PATCH");
      assert.equal(response.status, 200, response.html);
      return JSON.parse(response.html).version;
    }
    async function preview(version) {
      const response = await request(`${api}/export?version=${version}`);
      assert.equal(response.status, 200, response.html);
      return JSON.parse(response.html);
    }

    const initial = await save("The comparison proves the new timetable led to shorter waiting times.", 0);
    const reviewed = await request(api + "/review");
    assert.equal(reviewed.status, 200, reviewed.html);
    const { report } = JSON.parse(reviewed.html);
    assert.equal(report.version, initial);
    assert.equal(report.findings.find(({ category }) => category === "argument")?.location.paragraph, 3);
    const blocked = await preview(initial);
    assert.equal(blocked.readiness.eligible, false);
    assert.equal((await request(`${api}/export?version=${initial}&format=readiness&ready=1&preview=${blocked.fingerprint}`)).status, 422);

    const revised = await save("Waiting times were shorter after the timetable change. This comparison does not establish causation.", initial);
    const ready = await preview(revised);
    assert.equal(ready.readiness.eligible, true, JSON.stringify(ready.readiness));
    const download = await request(`${api}/export?version=${revised}&format=readiness&ready=1&preview=${ready.fingerprint}`);
    assert.equal(download.status, 200, download.html);
    assert.match(download.html, /Verified ready/);
    assert.equal((await preview(initial)).readiness.eligible, false);
  });

  const ownedTables = [
    ["research_projects", `id=eq.${id}`], ["research_sources", `id=eq.${source.id}`],
    ["research_project_revisions", `project_id=eq.${id}&version=eq.${version + 1}`],
    ["research_discovery_jobs", `id=eq.${jobId}`],
  ];
  for (const [table, query] of ownedTables) {
    const owner = await select(table, query);
    assert.equal(owner.status, 200, `${table} can be read by the owner`);
    assert.equal((await owner.json()).length, 1, `${table} contains the owner’s saved record`);
    const unsigned = await select(table, query, null);
    assert.ok([401, 403].includes(unsigned.status), `${table} denies unauthenticated access`);
  }
  const ownerAuthorization = userAuthorization;
  await signIn("another-researcher@penpal.example.test", "Confirm your PenPal email address");
  assert.ok(userAuthorization && userAuthorization !== ownerAuthorization, "Isolation check uses a second authenticated account");
  for (const [table, query] of ownedTables) {
    const other = await select(table, query);
    assert.equal(other.status, 200, `${table} applies row policies to the second account`);
    assert.deepEqual(await other.json(), [], `${table} hides the owner’s record`);
  }
  assert.equal((await request(jobApi)).status, 404);
  assert.equal((await request(projectApi, save)).status, 404);

  await t.test("25 concurrent accounts can read and finish literature searches", async (perf) => {
    await measureResearchPerformance(perf, async (number) => {
      const client = site.newClient();
      await signIn(`researcher-${number}@penpal.example.test`, "Confirm your PenPal email address", client);
      return { client, projectId: await createResearchProject(client, `Concurrency test project ${number}`) };
    });
  });
});
