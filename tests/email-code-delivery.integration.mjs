import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { createServer, request as sendRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { unzipSync, zipSync } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";
import { startEmailCodeSite } from "./support/email-code-site.mjs";
import { verifyPrivacyLifecycle } from "./support/privacy-lifecycle.mjs";
import { fixtureProviderDelayMs, measureResearchPerformance } from "./support/research-performance.mjs";

const previewOrigin = process.env.PENPAL_TEST_PREVIEW_ORIGIN;
const inboxOrigin = process.env.PENPAL_TEST_INBOX_ORIGIN;
const authOrigin = process.env.PENPAL_TEST_AUTH_ORIGIN;
const databaseOrigin = process.env.PENPAL_TEST_DATABASE_ORIGIN;
const productionOrigin = "https://production.penpal.example.test";
const doi = "10.1234/penpal-ci-citation";
const fallbackQuery = "household flood protection during provider interruption";
const publishedDoi = "10.1234/penpal-ci-published-copy";
const sourceTitle = "Household flood protection and recovery";
const workId = "W40001";
const disputedId = "W40002";
const disputedDoi = "10.1234/penpal-ci-disputed";
const disputedTitle = "Water storage measurements";
const partner = { id: "W40003", doi: "10.1234/penpal-ci-river", title: "River monitoring survey" };
const claimText = "The study reported protective measures";
const evidenceQuote = "Households in both districts reported using protective barriers.";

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
  const claimRequests = [];
  const writingRequests = [];
  let doiLookups = 0;
  let copyVersion = "submittedVersion";
  const work = {
    id: `https://openalex.org/${workId}`, display_name: sourceTitle,
    doi: `https://doi.org/${doi}`, publication_year: 2024,
    authorships: [{ author: { display_name: "Ada Example" } }],
    primary_location: { source: { display_name: "Example Research Review" } },
    abstract_inverted_index: { Households: [0], reported: [1], recovery: [2] }, is_retracted: false,
  };
  const reference = {
    DOI: doi, title: [sourceTitle], author: [{ given: "Ada", family: "Example" }],
    "article-number": "e00482", volume: "12", issue: "3",
    published: { "date-parts": [[2024]] }, "container-title": ["Example Research Review"], type: "journal-article",
  };
  globalThis.fetch = async (input, options) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname === "doi.org") {
      if ((options?.method ?? input.method) === "HEAD" && ["/" + doi, "/" + partner.doi].includes(url.pathname)) {
        return new Response(null, { status: 404 });
      }
      throw new Error("Unexpected DOI resolver request in the CI fixture");
    }
    if (url.hostname === "api.openalex.org") {
      if (url.pathname === "/works") {
        searches.push({ provider: "openalex", filter: url.searchParams.get("filter") });
        await delay(fixtureProviderDelayMs);
        if (url.searchParams.get("search") === fallbackQuery) return new Response(null, { status: 429 });
        return Response.json({ results: [work] });
      }
      if (url.pathname === `/works/${workId}`) return Response.json(work);
      if (url.pathname === "/works/doi:" + doi) {
        return ++doiLookups === 1 ? new Response(null, { status: 503 }) : Response.json(work);
      }
      if (url.pathname === `/works/doi:${publishedDoi}`) {
        const venue = { id: "https://openalex.org/S40001" };
        return Response.json({ ...work, locations: [
          { doi: work.doi, version: "publishedVersion", source: venue },
          { doi: publishedDoi, version: copyVersion, source: venue },
        ] });
      }
      if (url.pathname === `/works/${partner.id}`) return Response.json({
        ...work, id: `https://openalex.org/${partner.id}`, doi: partner.doi, display_name: partner.title,
      });
      if (url.pathname === `/works/${disputedId}`) return Response.json({
        ...work, id: `https://openalex.org/${disputedId}`, doi: disputedDoi, display_name: disputedTitle,
      });
      throw new Error("Unexpected OpenAlex request in the CI fixture");
    }
    if (url.hostname === "api.crossref.org") {
      if (url.pathname === "/works") {
        searches.push({ provider: "crossref", filter: url.searchParams.get("filter") });
        return Response.json({ message: { items: [reference] } });
      }
      if (url.pathname === `/works/${doi}`) return Response.json({ message: reference });
      if (url.pathname === `/works/${publishedDoi}`) return Response.json({ message: { ...reference, DOI: publishedDoi } });
      if (url.pathname === `/works/${partner.doi}`) return Response.json({ message: {
        ...reference, DOI: partner.doi, title: [partner.title], "article-number": "e01833",
      } });
      if (url.pathname === `/works/${disputedDoi}`) return Response.json({ message: {
        ...reference, DOI: disputedDoi, title: [disputedTitle], author: [{ given: "Amara", family: "Example" }],
      } });
      throw new Error("Unexpected Crossref request in the CI fixture");
    }
    if (url.hostname === "api.openai.com") {
      assert.equal(url.pathname, "/v1/responses");
      assert.equal(options.redirect, "error");
      assert.equal(options.method, "POST");
      const payload = JSON.parse(options.body);
      if (payload.text.format.name === "writing_suggestion") {
        writingRequests.push(JSON.parse(payload.input));
        assert.equal(payload.store, false);
        assert.deepEqual(payload.tools, []);
        return Response.json({ model: payload.model, status: "completed", service_tier: "default", usage: { total_tokens: 12,
          input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } },
          output: [{ type: "message", role: "assistant", status: "completed",
            content: [{ type: "output_text", text: JSON.stringify({ replacement: "The study described protective measures",
              explanation: "Simplified the wording.", evidenceQuote: null }) }] }] });
      }
      claimRequests.push(payload);
      assert.equal(payload.text.format.name, "claim_support");
      assert.equal(payload.store, false);
      assert.deepEqual(payload.tools, []);
      const { claim, access, evidence } = JSON.parse(payload.input);
      assert.deepEqual({ claim, access, evidence }, { claim: claimText, access: "excerpt", evidence: evidenceQuote });
      const quote = claimRequests.length === 1 ? "A quotation that the supplied passage does not contain." : evidenceQuote;
      const answer = { type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: JSON.stringify({ reason: "match", quote }) }] };
      const output = claimRequests.length === 2 ? [{ type: "function_call", name: "unexpected" }, answer] : [answer];
      return Response.json({ model: payload.model, status: "completed", usage: { total_tokens: 25 }, output });
    }
    return originalFetch(input, options);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  return { searches, claimRequests, writingRequests, markCopyPublished: () => { copyVersion = "publishedVersion"; } };
}

function createSupabaseGateway(captureUser, deletion, renewal, rowCap) {
  return createServer((request, response) => {
    const incoming = new URL(request.url, "http://127.0.0.1");
    const auth = incoming.pathname.startsWith("/auth/v1/");
    if (!auth && !incoming.pathname.startsWith("/rest/v1/")) return response.writeHead(404).end();
    if (incoming.pathname === "/auth/v1/user") {
      captureUser(request.headers.authorization);
    }
    if (incoming.pathname === "/auth/v1/token" && incoming.searchParams.get("grant_type") === "refresh_token") {
      renewal.requests++;
    }
    if (request.method === "DELETE" && incoming.pathname.startsWith("/auth/v1/admin/users/")) {
      if (incoming.pathname !== "/auth/v1/admin/users/" + deletion.ownerId) return response.writeHead(403).end();
      // Simulate an interruption before Auth receives the request, then forward the retry.
      if (++deletion.attempts === 1) {
        return response.writeHead(500, { "Content-Type": "application/json" })
          .end(JSON.stringify({ code: 500, msg: "Fixture interruption" }));
      }
    }
    const target = new URL(auth ? authOrigin : databaseOrigin);
    target.pathname = incoming.pathname.slice((auth ? "/auth/v1" : "/rest/v1").length);
    target.search = incoming.search;
    if (!auth && request.method === "GET" && rowCap.claimFilter && target.pathname === "/research_claim_assessments" &&
        target.searchParams.get("project_id") === "eq." + rowCap.projectId &&
        target.searchParams.get("draft_version") === rowCap.claimFilter) {
      // The server reports a matching assessment but its page arrives empty.
      return response.writeHead(206, { "Content-Type": "application/json", "Content-Range": "*/1" }).end("[]");
    }
    if (!auth && request.method === "GET" && rowCap.projectId &&
        target.searchParams.get("project_id") === "eq." + rowCap.projectId &&
        ["/research_sources", "/research_source_link_checks", "/research_matrix_fields", "/research_source_texts"].includes(target.pathname)) {
      // Keep the requested offset and Prefer count header so PostgREST returns the real total.
      target.searchParams.set("limit", "1");
      if (target.searchParams.get("offset") === "1") {
        const library = target.pathname === "/research_sources" && !target.searchParams.has("id");
        rowCap.secondPages.add(library ? "unfiltered library" : target.pathname);
      }
    }
    const headers = { ...request.headers, host: target.host };
    const expire = renewal.expireNext && target.pathname === "/verify";
    if (expire) headers["accept-encoding"] = "identity";
    const forward = sendRequest(target, { method: request.method, headers }, (upstream) => {
      if (expire && upstream.statusCode === 200) {
        // Advance only the SDK's expiry hint. Supabase still issues both
        // tokens and performs the real refresh on the next workspace visit.
        renewal.expireNext = false;
        let body = "";
        upstream.setEncoding("utf8");
        upstream.on("data", (chunk) => { body += chunk; });
        upstream.on("end", () => {
          const session = JSON.parse(body);
          session.expires_at = Math.floor(Date.now() / 1000) - 1;
          response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          response.end(JSON.stringify(session));
        });
        return;
      }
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

async function createResearchProject(client, title, { pathway = "undergraduate", mode = "proposal", details = {} } = {}) {
  const newProject = await client.request("/app/new");
  const id = newProject.html.match(/<input\b(?=[^>]*\bname="id")(?=[^>]*\bvalue="([a-f0-9-]{36})")[^>]*>/)?.[1];
  assert.ok(id, "Project form generated a project ID");
  const created = await client.submit(newProject, { ...details, id, title, pathway, mode, consent: "on" },
    { path: "/app/new", field: "id" });
  assert.equal(created.status, 303);
  assert.equal(created.location, `/app/projects/${id}`);
  return id;
}

async function verifyAnalysisRun({ request }, projectApi, dataset, csv, { parameters, columns, rows, verifyMetrics }) {
  const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
  assert.equal(dataset.sha256, sha256(csv));

  const analysisPath = `${projectApi}/datasets/${dataset.id}/analysis`;
  const settings = { id: randomUUID(), revision: 0, parameters };
  const started = await request(analysisPath, settings);
  assert.equal(started.status, 202, started.html);
  assert.equal(JSON.parse(started.html).id, settings.id);

  const runPath = `${analysisPath}?run=${settings.id}`;
  let run;
  const deadline = Date.now() + 36_000;
  do {
    const saved = await request(runPath);
    assert.equal(saved.status, 200, saved.html);
    ({ run } = JSON.parse(saved.html));
    if (run.status !== "running") break;
    await delay(200);
  } while (Date.now() < deadline);
  assert.equal(run.status, "completed", "Expected a saved worker result: " + JSON.stringify(run));
  assert.deepEqual(run.result.counts, {
    totalRows: rows.length, usedRows: rows.length, missingRows: 0, invalidRows: 0, otherGroupRows: 0,
  });
  verifyMetrics(run.result.metrics);
  assert.deepEqual(run.manifest.dataset, { id: dataset.id, revision: 0, sha256: dataset.sha256, parserVersion: dataset.parser_version });
  assert.equal(run.manifest.runnerSha256, process.env.PENPAL_ANALYSIS_RUNNER_SHA256);
  assert.equal(run.manifest.runnerVersion, "1.0.1");

  const packageResponse = await request(runPath + "&download=package");
  assert.equal(packageResponse.status, 200);
  const files = unzipSync(packageResponse.bytes);
  const job = JSON.parse(Buffer.from(files["job.json"]));
  const manifest = JSON.parse(Buffer.from(files["manifest.json"]));
  assert.deepEqual(job.parameters, parameters);
  assert.deepEqual(job.columns, columns);
  assert.deepEqual(job.rows, rows);
  assert.equal(sha256(files["job.json"]), run.manifest.inputSha256);
  assert.equal(sha256(files["runner.py"]), run.manifest.runnerSha256);
  assert.deepEqual(JSON.parse(Buffer.from(files["results.json"])), run.result);
  assert.equal(manifest.resultSha256, run.manifest.resultSha256);

  const replay = await fetch(process.env.PENPAL_ANALYSIS_WORKER_URL, {
    method: "POST", headers: {
      authorization: `Bearer ${process.env.PENPAL_ANALYSIS_WORKER_TOKEN}`, "Content-Type": "application/json",
    },
    body: Buffer.from(files["job.json"]), signal: AbortSignal.timeout(30_000),
  });
  assert.equal(replay.status, 200);
  const reproduced = await replay.json();
  assert.equal(reproduced.manifest.resultSha256, run.manifest.resultSha256);
  assert.deepEqual(reproduced.result, run.result);
  assert.equal((await request(analysisPath, settings)).status, 202, "A repeated run ID returns the original run");
  assert.equal((await request(analysisPath, { ...settings, parameters: { procedure: "frequency", variables: [1] } })).status, 409);
  return { analysisPath, datasetId: dataset.id, runPath, runId: run.id, settings };
}

test("preview email codes open the workspace and authenticate citation and dataset analysis workflows", { timeout: 180_000 }, async (t) => {
  assert.ok(authOrigin && inboxOrigin && previewOrigin && databaseOrigin && process.env.PENPAL_TEST_JWT_SECRET,
    "Run tests/fixtures/supabase-auth/run.sh");
  assert.ok(process.env.PENPAL_ANALYSIS_WORKER_URL && process.env.PENPAL_ANALYSIS_WORKER_TOKEN && process.env.PENPAL_ANALYSIS_RUNNER_SHA256,
    "Start the container-backed analysis gateway with tests/fixtures/supabase-auth/run.sh");
  const marker = process.env.PENPAL_TEST_SCAN_MARKER;
  assert.ok(marker && process.env.PENPAL_UPLOAD_SCANNER_URL && process.env.PENPAL_UPLOAD_SCANNER_TOKEN,
    "Start the packaged scanner with workers/upload-scan/test-compose.sh");
  const { searches: providerSearches, claimRequests, writingRequests, markCopyPublished } = useProviderFixtures(t);
  for (const url of [authOrigin, inboxOrigin, databaseOrigin]) {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/, "Use only the disposable loopback services for the privacy tests");
  }
  assert.equal(previewOrigin, "https://preview.penpal.example.test");
  process.env.PENPAL_ACCOUNT_DELETION_ENABLED = "1";
  process.env.PENPAL_ETTA_ALERTS = JSON.stringify({ errorsPer15Minutes: 1, dailyUsd: 0.00003 });
  process.env.PENPAL_ETTA_RATES_USD_PER_MILLION = JSON.stringify({ "gpt-6.1-terra": { input: 2, cachedInput: 1, output: 5 } });
  process.env.PENPAL_ETTA_PROVIDER_BUDGET = JSON.stringify({ project: "ci-model", monthlyUsd: 100,
    alertUsd: [0.000001], tasks: ["claim-check", "writing-suggestion"] });
  // Start with the benchmark's sign-in configuration. Only project writes
  // and later workflows should depend on a server-only Supabase key.
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.PENPAL_REGISTRATION_MODE;
  process.env.OPENAI_API_KEY = "ci-claim-response-fixture";
  let userAuthorization;
  const deletion = { ownerId: null, attempts: 0 };
  const renewal = { requests: 0, expireNext: false };
  const rowCap = { projectId: null, claimFilter: null, secondPages: new Set() };
  const gateway = createSupabaseGateway((value) => { userAuthorization = value; }, deletion, renewal, rowCap);
  const site = await startEmailCodeSite(t, gateway, {
    appUrl: previewOrigin, publishableKey: fixtureRoleKey("anon"),
  });
  const { request } = site;
  const email = "researcher@penpal.example.test";
  const seen = new Set();

  async function signIn(address, heading, client = site) {
    client.clearSession();
    await enterCode(address, heading, client);
  }

  async function enterCode(address, heading, { request, submit }, otherBrowser) {
    assert.equal((await request("/app")).location, "/login");
    const sender = otherBrowser ?? { request, submit };
    let page = await sender.submit(await sender.request("/login"), { email: address });
    assert.equal(page.status, 200);
    assert.ok(page.html.includes("one-time-code"), "PenPal offers the code field");
    const body = await readMessage(address, seen);
    assert.ok(body.includes(heading), "Supabase used the expected preview email template");
    assert.ok(!/\bhref\s*=/i.test(body), "Preview email has no clickable sign-in link");
    const code = body.match(/>(\d{6})<\/span>/)?.[1];
    assert.ok(code, "Mailpit received a six-digit code from Supabase Auth");
    if (otherBrowser) {
      page = await submit(await request("/login"), { email: address, intent: "use-code" });
      assert.ok(page.html.includes("from your latest PenPal email"), "Code entry can resume in another browser");
      assert.equal((await request("/app")).location, "/login");
    }
    const renewOnFirstVisit = renewal.expireNext;
    const accepted = await submit(page, { email: address, intent: "verify", code });
    assert.equal(accepted.status, 303);
    assert.equal(accepted.location, "/app");
    for (const visit of ["initial visit", "reload"]) {
      const workspace = await request("/app");
      assert.equal(workspace.status, 200);
      assert.ok(workspace.html.includes("Your projects"), "Signed-in workspace opens on " + visit);
      if (renewOnFirstVisit && visit === "initial visit") {
        assert.ok(workspace.headers.getSetCookie().length > 0, "The browser received the renewed session");
        assert.match(workspace.headers.get("cache-control") ?? "", /no-store/);
        assert.equal(workspace.headers.get("pragma"), "no-cache");
      }
    }
  }

  async function confirmedIdentity() {
    assert.ok(userAuthorization, "The workspace requested the authenticated user");
    const response = await fetch(authOrigin + "/user", { headers: { Authorization: userAuthorization } });
    assert.equal(response.status, 200);
    const { id, email: address, email_confirmed_at } = await response.json();
    assert.equal(address, email);
    assert.ok(id && email_confirmed_at, "Auth confirmed the expected fixture account");
    return id;
  }

  await t.test("registration, returning sign-in and renewal use one confirmed account without a server key", async () => {
    assert.ok(!process.env.SUPABASE_SECRET_KEY);
    await enterCode(email, "Confirm your PenPal email address", site);
    const account = await confirmedIdentity();
    const firstSession = userAuthorization;
    assert.equal((await request("/app/new")).status, 200);
    await site.signOut();
    userAuthorization = undefined;
    await delay(1100);
    const otherBrowser = site.newClient();
    assert.equal(renewal.requests, 0);
    renewal.expireNext = true;
    process.env.PENPAL_REGISTRATION_MODE = "existing-only";
    try {
      await enterCode(email, "Your PenPal sign-in code", site, otherBrowser);
    } finally {
      delete process.env.PENPAL_REGISTRATION_MODE;
    }
    assert.equal(renewal.expireNext, false);
    assert.equal(renewal.requests, 1, "Reload reused the refreshed session without repeating the exchange");
    assert.equal(await confirmedIdentity(), account);
    assert.ok(userAuthorization !== firstSession, "The returning researcher has a fresh session");
    assert.equal((await otherBrowser.request("/app")).location, "/login", "Only the browser that entered the code signs in");
  });
  await delay(1100);

  await t.test("the closed login form leaves an unknown address out of disposable Auth", async () => {
    const unknown = "unknown-pilot@penpal.example.test";
    const client = site.newClient();
    process.env.PENPAL_REGISTRATION_MODE = "existing-only";
    try {
      const form = await client.request("/login");
      const step = await client.submit(form, { email: unknown });
      assert.ok(step.html.includes("If this address has a PenPal account"));
      assert.ok(step.html.includes("one-time-code"));
      assert.equal((await client.request("/app")).location, "/login");
    } finally {
      delete process.env.PENPAL_REGISTRATION_MODE;
    }
    // This check is confined to the disposable loopback Auth service established above.
    const users = await fetch(authOrigin + "/admin/users", {
      headers: { Authorization: "Bearer " + fixtureRoleKey("service_role") },
    });
    assert.equal(users.status, 200);
    const accounts = (await users.json()).users;
    assert.ok(accounts.some(account => account.email === email));
    assert.ok(!accounts.some(account => account.email === unknown));
  });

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
  process.env.SUPABASE_SECRET_KEY = fixtureRoleKey("service_role");
  await t.test("concurrent retries of one synthetic scanner alert count once", async () => {
    const body = JSON.stringify({ p_event_key: randomUUID(), p_service: "scanner", p_failed: true,
      p_estimated_usd: null, p_unpriced: false, p_daily_usd: null, p_error_count: 1 });
    const send = async () => {
      const response = await fetch(databaseOrigin + "/rpc/record_research_service_signal", {
        method: "POST", body, headers: { Authorization: "Bearer " + process.env.SUPABASE_SECRET_KEY,
          "Content-Type": "application/json" },
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const results = await Promise.all([send(), send()]);
    assert.deepEqual(results.flat().map(alert => alert.metric), ["errors"]);
  });
  const details = { topic: "Household flood protection", degree: "BSc", discipline: "Geography",
    institution: "Synthetic College", language: "English", targetDate: "2027-02-28" };
  const id = await createResearchProject(site, projectTitle, { details });
  const projectPath = `/app/projects/${id}`;
  assert.ok((await request(projectPath)).html.includes(projectTitle));

  const jobId = randomUUID();
  const projectApi = `/api/projects/${id}`;
  await t.test("project details reopen and can be edited without replacing the starting profile", async () => {
    const path = projectApi + "/profile";
    const { revision } = JSON.parse((await request(path)).html);
    assert.equal(revision.version, 0);
    for (const [key, value] of Object.entries(details)) assert.equal(revision.profile[key], value);
    const update = { action: "save", version: 0, operationId: randomUUID(),
      profile: { ...revision.profile, institution: "", targetDate: "2027-03-15" } };
    const changed = await request(path, update, "PATCH");
    assert.equal(changed.status, 200, changed.html);
    assert.equal((await request(path, { ...update, operationId: randomUUID() }, "PATCH")).status, 409);
    assert.deepEqual(JSON.parse((await request(path)).html).revision.profile, update.profile);
    assert.deepEqual(JSON.parse((await request(path + "?version=0")).html).revision.profile, revision.profile);
  });
  const search = {
    action: "search", query: "household flood protection", year: "all", access: "all", publication: "all", includeCrossref: true,
  };
  const jobApi = `/api/jobs/${jobId}`;
  async function discover(id, input, api = projectApi) {
    const started = await request(api + "/discovery", { id, search: input });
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
  assert.equal(source.reference.number, "e00482");
  const repeated = await request(projectApi, save);
  assert.equal(JSON.parse(repeated.html).source.id, source.id);

  const record = await select("research_projects", `id=eq.${id}&select=draft,draft_version`);
  assert.equal(record.status, 200);
  const [{ draft, draft_version: version }] = await record.json();
  const paragraphIndex = 0;
  const paragraph = draft.content.filter(({ type }) => type === "paragraph")[paragraphIndex];
  assert.ok(paragraph, "New project contains a writable paragraph");
  await t.test("a source with a contradictory given name stays in the library but cannot be cited", async () => {
    const response = await request(projectApi, { action: "save", workId: disputedId });
    assert.equal(response.status, 200, response.html);
    const { source: disputed } = JSON.parse(response.html);
    assert.equal(disputed.verification, "conflict");
    assert.equal(disputed.reference, null);
    assert.equal(disputed.verifiedAt, null);
    const library = await request(`${projectPath}?view=literature&source=${disputed.id}`);
    assert.equal(library.status, 200);
    assert.ok(library.html.includes(disputedTitle));
    paragraph.content = [{ type: "citation", attrs: { sourceId: disputed.id } }];
    const blocked = await request(projectApi, { document: draft, version, operationId: randomUUID(), origin: "autosave" }, "PATCH");
    assert.equal(blocked.status, 422, blocked.html);
    assert.match(blocked.html, /verified or user-supplied source/);
  });
  paragraph.content = [{ type: "text", text: claimText + " " },
    { type: "citation", attrs: { sourceId: source.id } }];
  const revision = await request(projectApi, { document: draft, version, operationId: randomUUID(), origin: "autosave" }, "PATCH");
  assert.equal(revision.status, 200, revision.html);
  assert.equal(JSON.parse(revision.html).version, version + 1);
  const writing = await request(`${projectPath}?view=write`);
  assert.equal(writing.status, 200);
  assert.ok(writing.html.includes("Cited references") && writing.html.includes("Example, A."), "Reload shows the verified bibliography");
  assert.ok(writing.html.includes("Article e00482"), "Reload retains the verified article number");
  const sourcePage = await request(`${projectPath}?view=literature&source=${source.id}`);
  assert.equal(sourcePage.status, 200);
  assert.ok(sourcePage.html.includes(sourceTitle));

  const claimsApi = projectApi + "/claims";
  const evidenceId = randomUUID();
  let savedClaim;
  await t.test("claim checks save only grounded evidence and meter each provider call once", async () => {
    const attached = await request(`${projectApi}/sources/${source.id}/text`, {
      id: evidenceId, kind: "excerpt", locator: "Synthetic field report, paragraph 1",
      body: evidenceQuote, origin: { kind: "pasted" }, originUrl: null, rightsBasis: "owner",
      rightsNote: null, attestation: "source-text-v1",
    });
    assert.equal(attached.status, 201, attached.html);
    const hits = await request(claimsApi, { action: "find-passage", sourceId: source.id, query: "protective barriers" });
    assert.equal(hits.status, 200, hits.html);
    const { passages } = JSON.parse(hits.html);
    assert.equal(passages.length, 1);
    assert.equal(passages[0].text_id, evidenceId);
    assert.equal(passages[0].body, evidenceQuote);
    const input = {
      action: "assess", id: randomUUID(), sourceId: source.id, draftVersion: version + 1, consent: "claim-evidence-v1",
      span: { paragraph: paragraphIndex, from: 0, to: claimText.length },
      passage: { text_id: evidenceId, passage_no: passages[0].passage_no },
    };
    assert.equal((await request(claimsApi, { ...input, consent: "not-granted" })).status, 400);
    assert.equal((await request(claimsApi, { ...input, consent: "claim-metadata-only-v1" })).status, 400);
    // The saved OpenAlex record has an abstract. A stale metadata-only editor cannot consent to sending it.
    const staleEditor = await request(claimsApi, { ...input, consent: "claim-metadata-only-v1", passage: null });
    assert.equal(staleEditor.status, 409, staleEditor.html);
    assert.equal(staleEditor.headers.get("x-penpal-etta"), null);
    // Even a direct request with otherwise valid consent must stop before the provider
    // when the operation is not approved or its reservation exceeds the shared budget.
    const approved = process.env.PENPAL_ETTA_PROVIDER_BUDGET;
    try {
      for (const change of [{ tasks: ["writing-suggestion"] }, { monthlyUsd: 0.000002 }]) {
        process.env.PENPAL_ETTA_PROVIDER_BUDGET = JSON.stringify({ ...JSON.parse(approved), ...change });
        const stopped = await request(claimsApi, input);
        assert.equal(stopped.status, 503, stopped.html);
        const receipt = JSON.parse(stopped.headers.get("x-penpal-etta"));
        assert.equal(receipt.state, "not-sent");
        assert.equal(receipt.tokens, null);
        assert.equal(claimRequests.length, 0);
      }
    } finally {
      process.env.PENPAL_ETTA_PROVIDER_BUDGET = approved;
    }
    assert.equal(claimRequests.length, 0);
    const rejected = await request(claimsApi, input);
    assert.equal(rejected.status, 503, rejected.html);
    const rejectedReceipt = JSON.parse(rejected.headers.get("x-penpal-etta"));
    assert.equal(rejectedReceipt.state, "reported");
    assert.equal(rejectedReceipt.tokens, 25);
    assert.equal(claimRequests.length, 1);
    const empty = await request(claimsApi);
    assert.equal(empty.status, 200);
    assert.deepEqual(JSON.parse(empty.html).assessments, []);

    // Etta applies a per-account cooldown to model calls, including failed assessments.
    const throttled = await request(claimsApi, input);
    assert.equal(throttled.status, 429);
    assert.equal(JSON.parse(throttled.headers.get("x-penpal-etta")).state, "limited");
    assert.equal(claimRequests.length, 1);
    // Even a verbatim quote cannot legitimize a response containing a tool request.
    await delay(10_000);
    const unexpected = await request(claimsApi, input);
    assert.equal(unexpected.status, 503, unexpected.html);
    assert.equal(claimRequests.length, 2);
    assert.deepEqual(JSON.parse((await request(claimsApi)).html).assessments, []);
    const unchanged = await select("research_projects", `id=eq.${id}&select=draft,draft_version`);
    assert.deepEqual(await unchanged.json(), [{ draft, draft_version: version + 1 }]);

    await delay(10_000);
    const acceptedClaim = await request(claimsApi, input);
    assert.equal(acceptedClaim.status, 200, acceptedClaim.html);
    const receipt = JSON.parse(acceptedClaim.headers.get("x-penpal-etta"));
    assert.match(receipt.traceId, /^[\da-f-]{36}$/);
    assert.notEqual(receipt.traceId, rejectedReceipt.traceId);
    assert.deepEqual(receipt, { traceId: receipt.traceId, task: "claim-check", version: "claim-support-v1",
      state: "reported", tokens: 25, estimatedUsd: null });
    savedClaim = JSON.parse(acceptedClaim.html).assessment;
    assert.equal(savedClaim.status, "supported");
    assert.equal(savedClaim.excerpt, evidenceQuote);
    assert.equal(savedClaim.text_id, evidenceId);
    assert.equal(savedClaim.passage_no, passages[0].passage_no);
    // A lost browser response can be reconciled without making another model request.
    const lookup = { ...input, action: "lookup" };
    const recoveredClaim = await request(claimsApi, lookup);
    assert.equal(recoveredClaim.status, 200);
    assert.equal(recoveredClaim.headers.get("x-penpal-etta"), null);
    assert.deepEqual(JSON.parse(recoveredClaim.html).assessment, savedClaim);
    const absent = await request(claimsApi, { ...lookup, id: randomUUID() });
    assert.equal(absent.status, 200);
    assert.equal(absent.headers.get("x-penpal-etta"), null);
    assert.deepEqual(JSON.parse(absent.html), { assessment: null });
    for (const mismatch of [{ draftVersion: input.draftVersion + 1 }, { passage: null },
      { span: { ...input.span, from: 1 } }, { sourceId: randomUUID() }]) {
      const stale = await request(claimsApi, { ...lookup, ...mismatch });
      assert.equal(stale.status, 409);
      assert.equal(stale.headers.get("x-penpal-etta"), null);
      assert.equal(JSON.parse(stale.html).assessment, undefined);
    }
    assert.equal((await site.newClient().request(claimsApi, lookup)).status, 401);
    const replayClaim = await request(claimsApi, input);
    assert.equal(replayClaim.headers.get("x-penpal-etta"), null);
    assert.deepEqual(JSON.parse(replayClaim.html).assessment, savedClaim);
    assert.equal(claimRequests.length, 3);
    const ownerId = JSON.parse(Buffer.from(userAuthorization.split(".")[1], "base64url")).sub;
    const usage = await fetch(databaseOrigin + "/rpc/read_research_account_usage", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_owner_id: ownerId }),
    });
    assert.equal(usage.status, 200);
    const totals = await usage.json();
    assert.equal(totals.evidenceAttempts, 3);
    assert.equal(totals.month.reported, 75);
    assert.equal(totals.month.reserved, 0);
    assert.equal(totals.month.unconfirmed, 0);
    assert.equal((await site.newClient().request(claimsApi)).status, 401);
  });

  const writingApi = projectApi + "/suggestions";
  const writingPreview = { action: "preview", version: version + 1, mode: "clarity", includeContext: false,
    span: { paragraph: paragraphIndex, from: 0, to: claimText.length }, abstractSourceId: null };
  await t.test("only confirmed writing text leaves PenPal and a changed preview cannot spend a model call", async () => {
    assert.equal((await site.newClient().request(writingApi, writingPreview)).status, 401);
    const preview = await request(writingApi, writingPreview);
    assert.equal(preview.status, 200, preview.html);
    assert.match(preview.headers.get("cache-control"), /private, no-store/);
    assert.equal(preview.headers.get("x-penpal-etta"), null);
    const { disclosure, quote } = JSON.parse(preview.html);
    assert.ok(quote.estimate > 850);
    assert.deepEqual(quote.allowance, { day: 300000 - 75, month: 2000000 - 75, attempts: 57, warning: null, blocked: null });
    assert.deepEqual(disclosure.input, { selection: claimText, context: null, sourceTitles: [], abstract: null });
    const extra = await request(writingApi, { ...writingPreview, includeContext: true });
    assert.equal(extra.status, 200, extra.html);
    assert.deepEqual(JSON.parse(extra.html).disclosure.input.sourceTitles, [sourceTitle]);
    assert.ok(JSON.parse(extra.html).quote.estimate > quote.estimate);
    const input = { ...writingPreview, action: "generate", id: randomUUID(), fingerprint: disclosure.fingerprint };
    assert.equal((await request(writingApi, input)).status, 400);
    const approved = { ...input, consent: "selected-writing-v2" };
    for (const changed of [{ includeContext: true }, { mode: "tone" }, { fingerprint: "a".repeat(64) }]) {
      const conflict = await request(writingApi, { ...approved, ...changed });
      assert.equal(conflict.status, 409, conflict.html);
      assert.equal(conflict.headers.get("x-penpal-etta"), null);
    }
    assert.equal(writingRequests.length, 0);
    await delay(10_000); // Respect the existing cooldown after the last consented claim.
    const staged = await request(writingApi, approved);
    assert.equal(staged.status, 200, staged.html);
    assert.equal(JSON.parse(staged.html).suggestion.status, "staged");
    assert.equal(JSON.parse(staged.headers.get("x-penpal-etta")).version, "selected-writing-v2");
    const replay = await request(writingApi, approved);
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get("x-penpal-etta"), null);
    assert.deepEqual(writingRequests, [disclosure.input]);
    const ledger = await select("research_model_reservations", "task=eq.writing-suggestion&select=estimated_units",
      "Bearer " + process.env.SUPABASE_SECRET_KEY);
    assert.deepEqual(await ledger.json(), [{ estimated_units: quote.estimate }]);
    assert.equal((await request(writingApi, { action: "reject", id: input.id })).status, 200);
    const unchanged = await select("research_projects", `id=eq.${id}&select=draft,draft_version`);
    assert.deepEqual(await unchanged.json(), [{ draft, draft_version: version + 1 }]);
  });

  // Let the writing request's cooldown elapse while the non-model workflows run.
  const nextClaimAt = performance.now() + 10_000;
  const protectedDownloads = [];
  await t.test("ClamAV checks source files before they become searchable evidence", async (scan) => {
    const path = projectApi + "/sources/" + source.id + "/text";
    const file = {
      id: randomUUID(), kind: "excerpt", locator: "Appendix A",
      origin: { kind: "text-file", fileName: "field-notes.txt" }, originUrl: null,
      rightsBasis: "owner", rightsNote: null, attestation: "source-text-v1",
    };
    const detail = path + "?text=" + file.id;
    const list = await request(path);
    assert.equal(list.status, 200);
    assert.equal(JSON.parse(list.html).uploadsConfigured, true);
    const blocked = await request(path, { ...file, body: "Quarantined sample " + marker });
    assert.equal(blocked.status, 422, blocked.html);
    assert.match(blocked.html, /blocked by PenPal/);
    assert.equal((await request(detail)).status, 404);
    const find = () => request(claimsApi, { action: "find-passage", sourceId: source.id, query: "stratification" });
    const clean = { ...file, body: "\uFEFFSample stratification\r\nby district.\r\n" };
    for (const attempt of [1, 2]) {
      const response = await request(path, clean);
      assert.equal(response.status, 201, "Clean attachment attempt " + attempt + " should be idempotent.");
      const { entry } = JSON.parse(response.html);
      assert.equal(entry.id, file.id);
      assert.equal(entry.origin, "text-file");
      assert.equal(entry.file_name, file.origin.fileName);
    }
    const saved = JSON.parse((await request(detail)).html).entry;
    assert.equal(saved.body, "Sample stratification\nby district.");
    const matching = JSON.parse((await find()).html).passages;
    assert.equal(matching.filter(item => item.text_id === file.id).length, 1);
    assert.equal((await site.newClient().request(detail)).status, 401);
    protectedDownloads.push(detail);

    await scan.test("matrix fields retain the right section when two attachments both start at passage 1", async () => {
      const matrix = projectApi + "/matrix";
      const inputs = [
        ["methods", file.id, file.locator, "Sampling by district"],
        ["findings", evidenceId, "Synthetic field report, paragraph 1", "Barriers were used"],
      ];
      for (const [field, text_id, locator, detail] of inputs) {
        const saved = await request(matrix, {
          action: "save-field", sourceId: source.id, field, status: "recorded", detail,
          passage: { text_id, passage_no: 1 }, version: 0,
        });
        assert.equal(saved.status, 200, saved.html);
        assert.equal(JSON.parse(saved.html).field.locator, locator);
      }
      rowCap.projectId = id;
      try {
        const attachments = await request(path);
        assert.equal(attachments.status, 200, attachments.html);
        const { texts } = JSON.parse(attachments.html);
        assert.equal(texts.length, 2);
        const refreshed = await request(matrix);
        assert.equal(refreshed.status, 200, refreshed.html);
        const { fields } = JSON.parse(refreshed.html);
        for (const [field, text_id, locator, detail] of inputs) {
          assert.equal(texts.find(text => text.id === text_id)?.locator, locator);
          const entry = fields.find(item => item.source_id === source.id && item.field === field);
          assert.deepEqual(entry, {
            field, text_id, locator, detail, version: 1, passage_no: 1, status: "recorded", source_id: source.id,
          });
        }
        assert.deepEqual(rowCap.secondPages, new Set(["/research_source_texts", "/research_matrix_fields"]));
      } finally {
        rowCap.projectId = null;
        rowCap.secondPages.clear();
      }
      assert.equal((await site.newClient().request(matrix)).status, 401);
      protectedDownloads.push(matrix);
    });
  });
  const datasetCsv = "Measurement,Notes\n1,red\n2,green\n3,blue\n";
  let scannedDataset;
  await t.test("signed-in uploads pass through the packaged ClamAV scanner before storage", async () => {
    const text = "Introduction\n\nThis document contains synthetic research notes.\n";
    const cases = [
      { kind: "manuscript", purpose: "manuscript", clean: text, blocked: text + marker, filename: "manuscript.txt" },
      { kind: "guidance", purpose: "programme-guide", clean: text, blocked: text + marker, filename: "guide.txt" },
      { kind: "ethics", purpose: "ethics-support", clean: text, blocked: text + marker, filename: "ethics.txt" },
      { kind: "dataset", clean: datasetCsv, blocked: `Measurement,Notes\n1,${marker}\n`, filename: "measurements.csv" },
    ];
    for (const file of cases) {
      const path = projectApi + (file.kind === "dataset" ? "/datasets" : "/imports");
      const listing = file.purpose ? `${path}?kind=${file.kind}` : path;
      const readArchive = async () => {
        const response = await request(listing);
        assert.equal(response.status, 200, response.html);
        const records = JSON.parse(response.html);
        if (file.kind === "dataset") {
          assert.deepEqual(records.configured, { imports: true, analysis: true });
          assert.match(response.headers.get("cache-control"), /private, no-store/);
        }
        return records[file.purpose ? "imports" : "datasets"];
      };
      const upload = (value) => request(path, Buffer.from(value), "POST", {
        "Content-Type": "application/octet-stream",
        "x-penpal-file-name": file.filename,
        ...(file.purpose && { "x-penpal-file-purpose": file.purpose }),
      });
      const blocked = await upload(file.blocked);
      assert.equal(blocked.status, 422, blocked.html);
      assert.match(blocked.html, /blocked by PenPal/);
      assert.deepEqual(await readArchive(), []);

      const clean = await upload(file.clean);
      assert.equal(clean.status, 201, clean.html);
      const record = JSON.parse(clean.html)[file.purpose ? "manuscript" : "dataset"];
      if (file.kind === "dataset") scannedDataset = record;
      const downloadPath = `${path}/${record.id}?download=1`;
      const download = await request(downloadPath);
      assert.equal(download.status, 200);
      assert.deepEqual(download.bytes, Buffer.from(file.clean));
      assert.deepEqual((await readArchive()).map(({ id }) => id), [record.id]);
      assert.equal((await site.newClient().request(downloadPath)).status, 401);
      protectedDownloads.push(downloadPath);
    }
  });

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

  const methodsPath = projectApi + "/methods";
  const analysisVariable = "Measurement";
  let confirmedPlan;
  await t.test("a methods plan must cover the current research profile before confirmation", async () => {
    const profilePath = projectApi + "/profile";
    const baselineResponse = await request(profilePath);
    assert.equal(baselineResponse.status, 200, baselineResponse.html);
    const { revision: baseline } = JSON.parse(baselineResponse.html);
    const outcome = {
      objective: "Summarize observed measurements",
      question: "What is the mean measurement in the observed sample?",
      hypothesis: "",
      variable: analysisVariable,
      method: "Review the three recorded observations.",
      evidence: "The Measurement column in measurements.csv.",
      analysis: "Report the arithmetic mean with the count of included observations.",
    };
    const limitations = {
      ...outcome,
      objective: "Describe the limits of the observed sample",
      question: "Which observations support the reported summary?",
      analysis: "Describe the observed sample and limit the interpretation to those rows.",
    };
    async function saveProfile(previous, rows) {
      const response = await request(profilePath, {
        action: "save", version: previous.version, operationId: randomUUID(),
        profile: {
          ...previous.profile, objectives: rows.map(({ objective }) => objective),
          questions: rows.map(({ question }) => question), variables: [analysisVariable], dataStage: "collected",
        },
      }, "PATCH");
      assert.equal(response.status, 200, response.html);
      return JSON.parse(response.html);
    }

    const emptyPlan = await request(methodsPath, {
      version: 0, profileVersion: baseline.version, operationId: randomUUID(), confirm: false,
      plan: { design: "quantitative", rationale: "Summarise the observations.", rows: [] },
    });
    assert.equal(emptyPlan.status, 201, emptyPlan.html);
    const beforeProfile = await request(projectPath + "?view=methods");
    assert.equal(beforeProfile.status, 200);
    assert.match(beforeProfile.html, /Add objectives in the research profile/);

    const { revision: firstProfile } = await saveProfile(baseline, [outcome]);
    const afterProfile = await request(projectPath + "?view=methods");
    assert.equal(afterProfile.status, 200);
    assert.match(afterProfile.html, /Choose Match current objectives/);
    assert.doesNotMatch(afterProfile.html, /Add objectives in the research profile/);
    const plan = { design: "quantitative", rationale: "The question asks for a numeric summary of recorded observations.", rows: [outcome] };
    const initial = await request(methodsPath, {
      version: JSON.parse(emptyPlan.html).revision.version, profileVersion: firstProfile.version, operationId: randomUUID(), confirm: true, plan,
    });
    assert.equal(initial.status, 201, initial.html);
    const { revision: firstPlan } = JSON.parse(initial.html);
    assert.ok(firstPlan.confirmed_at);
    assert.equal(firstPlan.profile_version, firstProfile.version);

    const { revision: revisedProfile, reviews } = await saveProfile(firstProfile, [outcome, limitations]);
    assert.ok(reviews.some(({ area, changed_version }) => area === "analysis" && changed_version === revisedProfile.version));
    const stale = await request(methodsPath, {
      version: firstPlan.version, profileVersion: firstProfile.version, operationId: randomUUID(), confirm: true, plan,
    });
    assert.equal(stale.status, 409, stale.html);
    const update = { version: firstPlan.version, profileVersion: revisedProfile.version, confirm: true };
    const unmapped = await request(methodsPath, { ...update, operationId: randomUUID(), plan });
    assert.equal(unmapped.status, 422, unmapped.html);
    const saved = await request(methodsPath, {
      ...update, operationId: randomUUID(), plan: { ...plan, rows: [outcome, limitations] },
    });
    assert.equal(saved.status, 201, saved.html);
    confirmedPlan = JSON.parse(saved.html).revision;
    assert.ok(confirmedPlan.confirmed_at);
    assert.equal(confirmedPlan.profile_version, revisedProfile.version);
    const history = await request(`${methodsPath}?version=${firstPlan.version}`);
    assert.equal(history.status, 200, history.html);
    assert.deepEqual(JSON.parse(history.html).revision, firstPlan);
    assert.equal((await site.newClient().request(methodsPath)).status, 401);
  });

  assert.ok(scannedDataset, "The scanner integration saved the dataset for analysis");
  assert.ok(confirmedPlan, "Confirm the current methods plan before running the synthetic analysis");
  const analysis = await verifyAnalysisRun(site, projectApi, scannedDataset, Buffer.from(datasetCsv), {
    parameters: { procedure: "descriptive", variables: [1] },
    columns: [{ id: 1, name: "Measurement", type: "number" }],
    rows: [[1], [2], [3]],
    verifyMetrics: (metrics) => assert.equal(metrics.mean, 2),
  });
  assert.equal((await site.newClient().request(analysis.runPath + "&download=package")).status, 401);

  await t.test("Welch inference survives CSV import, small units, storage and exact job replay", async () => {
    const csv = Buffer.from("Signal,Group,Notes\n2e-90,A,red\n4e-90,A,green\n6e-90,A,blue\n1e-90,B,red\n2e-90,B,green\n3e-90,B,blue\n");
    const upload = await request(projectApi + "/datasets", csv, "POST", {
      "Content-Type": "application/octet-stream", "x-penpal-file-name": "signal.csv",
    });
    assert.equal(upload.status, 201, upload.html);
    const { dataset } = JSON.parse(upload.html);
    const comparison = await verifyAnalysisRun(site, projectApi, dataset, csv, {
      parameters: { procedure: "welch", variables: [1, 2], groups: ["A", "B"] },
      columns: [{ id: 1, name: "Signal", type: "number" }, { id: 2, name: "Group", type: "text" }],
      rows: [[2e-90, "A"], [4e-90, "A"], [6e-90, "A"], [1e-90, "B"], [2e-90, "B"], [3e-90, "B"]],
      verifyMetrics(metrics) {
        assert.ok(Math.abs(metrics.t - 2 / Math.sqrt(5 / 3)) < 1e-12);
        assert.ok(Math.abs(metrics.degreesOfFreedom - 50 / 17) < 1e-12);
        assert.ok(Math.abs(metrics.pValue - 0.220880840494096) < 1e-12);
        assert.ok(Math.abs(metrics.meanDifference / 1e-90 - 2) < 1e-12);
      },
    });
    const path = comparison.runPath + "&download=package";
    assert.equal((await site.newClient().request(path)).status, 401);
    const selected = comparison.runPath + "&download=selected";
    assert.equal((await site.newClient().request(selected)).status, 401);
    assert.equal((await request(selected + "&download=package")).status, 400);
    const slim = await request(selected);
    assert.equal(slim.status, 200);
    const slimFiles = unzipSync(slim.bytes);
    const fullFiles = unzipSync((await request(path)).bytes);
    assert.deepEqual(slimFiles["job.json"], fullFiles["job.json"]);
    assert.match(Buffer.from(fullFiles["cleaned-data.csv"]).toString(), /Notes/);
    for (const name of ["cleaned-data.csv", "column-dictionary.csv"]) {
      const content = Buffer.from(slimFiles[name]).toString();
      assert.match(content, /Signal/);
      assert.match(content, /Group/);
      assert.doesNotMatch(content, /Notes|red|green|blue/);
    }
    protectedDownloads.push(path, selected);
  });

  await t.test("both verified-ready exports preserve the corrected revision and distinguish same-year references", async (study) => {
    const manuscriptId = await createResearchProject(site, "Household protection and recovery study", { pathway: "paper", mode: "completed" });
    const api = `/api/projects/${manuscriptId}`;
    const citationSource = await request(api, save);
    assert.equal(citationSource.status, 200, citationSource.html);
    const { source: cited } = JSON.parse(citationSource.html);
    assert.equal(cited.verification, "verified");
    assert.equal(cited.doi, doi);
    const other = await request(api, { action: "save", workId: partner.id });
    assert.equal(other.status, 200, other.html);
    const { source: second } = JSON.parse(other.html);
    assert.equal(second.verification, "verified");
    const heading = (id, title) => ({ type: "sectionHeading", attrs: { id, title, level: 1 } });
    const paragraph = (text) => ({ type: "paragraph", content: [{ type: "text", text }] });
    async function saveManuscript(conclusion, version) {
      const citedConclusion = paragraph(conclusion + " ");
      citedConclusion.content.push({ type: "citation", attrs: { sourceId: cited.id } });
      const fieldwork = paragraph("The fieldwork included river observations ");
      fieldwork.content.push({ type: "citation", attrs: { sourceId: second.id } });
      const document = { type: "doc", content: [
        heading("introduction", "Introduction"), paragraph("The study examined household recovery following flooding."),
        heading("methods", "Methods"), paragraph("We compared survey responses from two districts."),
        heading("discussion", "Discussion"), citedConclusion, fieldwork,
        heading("limits", "Limitations"), paragraph("Observations were limited to households that responded to the survey."),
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

    const overstatement = "The comparison proves that protective barriers led to faster recovery.";
    const correction = claimText + ". This comparison does not establish causation.";
    const initial = await saveManuscript(overstatement, 0);
    const reviewed = await request(api + "/review");
    assert.equal(reviewed.status, 200, reviewed.html);
    const { report } = JSON.parse(reviewed.html);
    assert.equal(report.version, initial);
    assert.equal(report.findings.find(({ category }) => category === "argument")?.location.paragraph, 3);
    const blocked = await preview(initial);
    assert.equal(blocked.readiness.eligible, false);
    assert.equal((await request(`${api}/export?version=${initial}&format=readiness&ready=1&preview=${blocked.fingerprint}`)).status, 422);
    for (const format of ["docx", "pdf"]) {
      const result = await request(`${api}/export?version=${initial}&format=${format}&ready=1&preview=${blocked.fingerprint}`);
      assert.equal(result.status, 422, result.html);
    }

    const revised = await saveManuscript(correction, initial);
    const ready = await preview(revised);
    assert.equal(ready.readiness.eligible, true, JSON.stringify(ready.readiness));
    assert.equal(ready.version, revised);
    assert.equal(ready.referenceCount, 2);
    assert.equal(ready.pdfAvailable, true);
    assert.equal((await request(`${api}/export?version=${revised}&format=docx&ready=1&preview=${blocked.fingerprint}`)).status, 409);
    const download = await request(`${api}/export?version=${revised}&format=readiness&ready=1&preview=${ready.fingerprint}`);
    assert.equal(download.status, 200, download.html);
    assert.match(download.html, /Verified ready/);

    const types = { docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", pdf: "application/pdf" };
    const exports = new Map();
    for (const [format, type] of Object.entries(types)) {
      const path = `${api}/export?version=${revised}&format=${format}&ready=1&preview=${ready.fingerprint}`;
      const file = await request(path);
      assert.equal(file.status, 200, `${format} download status`);
      assert.equal(file.headers.get("content-type"), type);
      assert.equal(file.headers.get("x-penpal-revision"), String(revised + 1));
      assert.equal(file.headers.get("x-penpal-readiness"), "verified-ready");
      assert.equal((await site.newClient().request(path)).status, 401);
      protectedDownloads.push(path);
      exports.set(format, file.bytes);
    }
    const docx = unzipSync(exports.get("docx"));
    const xml = Buffer.from(docx["word/document.xml"]).toString("utf8");
    assert.ok(Buffer.from(docx["docProps/core.xml"]).toString("utf8").includes(`<cp:revision>${revised + 1}</cp:revision>`));
    assert.match(xml, /w:anchor="PenPalRef1"/);
    assert.match(xml, /w:name="PenPalRef1"/);
    assert.match(xml, /w:anchor="PenPalRef2"/);
    assert.match(xml, /w:name="PenPalRef2"/);
    const pdf = await getDocumentProxy(new Uint8Array(exports.get("pdf")));
    try {
      const { info } = await pdf.getMetadata();
      assert.ok(info.Subject.endsWith(`Revision ${revised + 1}`));
      assert.ok(await pdf.getDestination("PenPalRef1"));
      assert.ok(await pdf.getDestination("PenPalRef2"));
      const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, index) => pdf.getPage(index + 1)));
      const annotations = await Promise.all(pages.map((page) => page.getAnnotations()));
      assert.ok(annotations.flat().some(({ dest }) => dest === "PenPalRef1"));
      const { text } = await extractText(pdf, { mergePages: true });
      for (const contents of [xml, text.replace(/\s+/g, " ")]) {
        for (const phrase of [correction, "(Example, 2024a)", "(Example, 2024b)", sourceTitle,
          "Article e00482", doi, partner.title, partner.doi, "Article e01833"]) assert.ok(contents.includes(phrase), `Export includes ${phrase}`);
        assert.ok(contents.includes("Example, A. (2024a). " + sourceTitle));
        assert.ok(contents.includes("Example, A. (2024b). " + partner.title));
        assert.ok(!contents.includes(overstatement));
      }
    } finally { await pdf.loadingTask.destroy(); }
    assert.equal((await preview(initial)).readiness.eligible, false);

    await study.test("deleting reviewed evidence requires a fresh supported review before verified-ready export", async () => {
      const claims = api + "/claims";
      const textPath = api + "/sources/" + cited.id + "/text";
      const claim = claimText;
      const owner = await select("research_projects", "id=eq." + manuscriptId + "&select=owner_id");
      assert.equal(owner.status, 200);
      const projects = await owner.json();
      assert.equal(projects.length, 1);
      const [{ owner_id }] = projects;

      async function attachExcerpt(sourceId, quotation) {
        const textId = randomUUID();
        const attached = await request(api + "/sources/" + sourceId + "/text", {
          id: textId, kind: "excerpt", locator: "Synthetic evidence", body: quotation,
          origin: { kind: "pasted" }, originUrl: null, rightsBasis: "owner", rightsNote: null, attestation: "source-text-v1",
        });
        assert.equal(attached.status, 201, attached.html);
        return textId;
      }
      // Seed only the earlier and unrelated checks. The replacement goes through
      // the signed-in claim API, which must discover the removal on its own.
      async function seedCheck(sourceId, paragraph, wording, quotation) {
        const textId = await attachExcerpt(sourceId, quotation), checkId = randomUUID();
        const seeded = await fetch(databaseOrigin + "/research_claim_assessments", {
          method: "POST", headers: { Authorization: "Bearer " + process.env.SUPABASE_SECRET_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ id: checkId, owner_id, project_id: manuscriptId, source_id: sourceId, draft_version: revised,
            paragraph_no: paragraph, span_start: 0, span_end: wording.length, claim: wording, text_id: textId, passage_no: 1,
            evidence_access: "excerpt", status: "supported", rationale: "The excerpt supports this statement.",
            excerpt: quotation, model: "fixture-model", assessment_version: "claim-support-v1" }),
        });
        assert.equal(seeded.status, 201);
        return { textId, checkId };
      }
      async function confirm(checkId, note) {
        const reviewed = await request(claims, { action: "review", id: checkId, version: 0, status: "supported", note });
        assert.equal(reviewed.status, 200, reviewed.html);
        assert.equal(JSON.parse(reviewed.html).assessment.reviewer_status, "supported");
      }

      const original = await seedCheck(cited.id, 2, claim, "Synthetic original survey recorded household barrier use.");
      await confirm(original.checkId, "Private review of the original survey.");
      const prior = await preview(revised);
      assert.equal(prior.readiness.eligible, true);
      const deletedPath = textPath + "?text=" + original.textId;
      assert.equal((await site.newClient().request(deletedPath, undefined, "DELETE")).status, 401);
      const removed = await request(deletedPath, undefined, "DELETE");
      assert.equal(removed.status, 200, removed.html);
      assert.equal((await request(deletedPath)).status, 404);
      const pending = await request(claims);
      assert.equal(pending.status, 200, pending.html);
      assert.doesNotMatch(pending.html, /Synthetic original survey|Private review of the original survey/);
      const { assessments, reassessments } = JSON.parse(pending.html);
      assert.deepEqual(assessments, []);
      assert.equal(reassessments.length, 1);
      const marker = reassessments[0];
      assert.ok(marker.id);
      assert.equal(marker.claim, claim);
      assert.equal(marker.requires_reviewer, true);
      assert.equal(marker.reviewId, undefined);
      assert.equal(marker.source_id, cited.id);
      assert.equal(marker.draft_version, revised);
      assert.deepEqual([marker.paragraph_no, marker.span_start, marker.span_end], [2, 0, claim.length]);
      protectedDownloads.push(claims);

      const review = await request(api + "/review");
      assert.equal(review.status, 200, review.html);
      const finding = JSON.parse(review.html).report.findings.find(item => item.reassessment);
      assert.equal(finding?.severity, "critical");
      const decision = { draftVersion: revised, version: 0, findingKey: finding.key, note: "Reviewed this warning." };
      assert.equal((await request(api + "/review", { ...decision, state: "resolved" }, "PATCH")).status, 422);
      assert.equal((await request(api + "/review", { ...decision, state: "acknowledged" }, "PATCH")).status, 200);
      const held = await preview(revised);
      assert.equal(held.readiness.eligible, false);
      const blockers = held.readiness.blockers;
      assert.equal(blockers.current, true);
      assert.equal(blockers.items[0].reassessment, true);
      assert.equal(blockers.items[0].recheck, [revised, 3, cited.id, 0, claim.length].join("."));
      assert.equal(JSON.stringify(blockers).includes(claim), false);
      assert.doesNotMatch(JSON.stringify(blockers), /Synthetic original survey|Private review|Reviewed this warning/);
      for (const format of ["readiness", "docx", "pdf"]) {
        const path = api + "/export?version=" + revised + "&format=" + format + "&ready=1&preview=";
        assert.equal((await request(path + prior.fingerprint)).status, 409);
        assert.equal((await request(path + held.fingerprint)).status, 422);
      }

      const unrelated = await seedCheck(second.id, 3, "The fieldwork included river observations", "Observers recorded river conditions.");
      await confirm(unrelated.checkId, "The field record supports the separate statement.");
      assert.equal((await preview(revised)).readiness.eligible, false);

      const replacementText = await attachExcerpt(cited.id, evidenceQuote);
      const recheck = {
        action: "assess", id: randomUUID(), sourceId: cited.id, draftVersion: revised, consent: "claim-evidence-v1",
        span: { paragraph: 2, from: 0, to: claim.length }, passage: { text_id: replacementText, passage_no: 1 },
      };
      const remaining = Math.ceil(nextClaimAt - performance.now());
      if (remaining > 0) await delay(remaining);
      const before = claimRequests.length;
      const checked = await request(claims, recheck);
      assert.equal(checked.status, 200, checked.html);
      assert.equal(JSON.parse(checked.headers.get("x-penpal-etta")).state, "reported");
      const replacement = JSON.parse(checked.html).assessment;
      assert.equal(replacement.id, recheck.id);
      assert.equal(replacement.status, "supported");
      assert.equal(replacement.text_id, replacementText);
      assert.deepEqual(replacement.reassesses, [marker.id]);
      const retried = await request(claims, recheck);
      assert.equal(retried.status, 200, retried.html);
      assert.equal(retried.headers.get("x-penpal-etta"), null);
      assert.deepEqual(JSON.parse(retried.html).assessment, replacement);
      assert.equal(claimRequests.length, before + 1);
      assert.equal((await preview(revised)).readiness.eligible, false, "Model support cannot replace a reviewer decision");
      const reopened = await request(claims);
      assert.equal(reopened.status, 200, reopened.html);
      const panel = JSON.parse(reopened.html);
      assert.equal(panel.reassessments[0].reviewId, replacement.id);
      assert.equal(panel.assessments.filter(item => item.id === replacement.id).length, 1);
      await confirm(panel.reassessments[0].reviewId, "The replacement survey supports the claim.");
      assert.equal(claimRequests.length, before + 1, "Reviewing a saved assessment must not call the provider again");
      const cleared = await request(claims);
      assert.equal(cleared.status, 200, cleared.html);
      assert.deepEqual(JSON.parse(cleared.html).reassessments, []);
      const restored = await preview(revised);
      assert.equal(restored.readiness.eligible, true, JSON.stringify(restored.readiness));
      assert.equal(restored.readiness.blockers.total, 0);
      assert.equal((await request(api + "/export?version=" + revised + "&format=readiness&ready=1&preview=" + restored.fingerprint)).status, 200);
    });

    // The same manuscript must surface both missing DOI links even with a one-row provider cap.
    rowCap.projectId = manuscriptId;
    try {
      const editor = await request(`/app/projects/${manuscriptId}?view=write`);
      assert.equal(editor.status, 200);
      // Check the rendered bibliography, not serialized draft or source props.
      const bibliography = editor.html.match(/<section class="references">([\s\S]*?)<\/section>/)?.[1];
      assert.ok(bibliography?.includes(sourceTitle) && bibliography.includes(partner.title));
      assert.ok(rowCap.secondPages.has("unfiltered library"));

      // Neither a missing current assessment nor missing prior reviews can count as a clean review.
      for (const filter of ["eq." + revised, "lt." + revised]) {
        rowCap.claimFilter = filter;
        const { readiness } = await preview(revised);
        assert.equal(readiness.eligible, false, filter);
        assert.equal(readiness.checks.find(check => check.label === "Review coverage")?.passed, false, filter);
      }
      rowCap.claimFilter = null;
      assert.equal((await preview(revised)).readiness.eligible, true);
      rowCap.secondPages.clear();

      const auditPath = api + "/citation-audit";
      const refreshed = await request(auditPath, {});
      assert.equal(refreshed.status, 200, refreshed.html);
      const audit = JSON.parse(refreshed.html);
      assert.equal(audit.checked, 2);
      assert.equal(audit.missing, 2);
      assert.equal(audit.unavailable, 0);
      assert.equal(audit.skipped, 0);
      const saved = await request(auditPath);
      assert.equal(saved.status, 200, saved.html);
      for (const { checks } of [audit, JSON.parse(saved.html)]) {
        assert.equal(checks.length, 2);
        assert.deepEqual(new Map(checks.map((check) => [check.source_id, [check.doi, check.status]])),
          new Map([[cited.id, [doi, "missing"]], [second.id, [partner.doi, "missing"]]]));
      }
      const missingLink = (issue) => issue.title === "DOI link did not resolve";
      const updated = await preview(revised);
      assert.equal(updated.referenceCount, 2);
      assert.equal(updated.warnings.filter(missingLink).length, 2);
      assert.equal(updated.readiness.eligible, false);
      const reviewedAgain = await request(api + "/review");
      assert.equal(reviewedAgain.status, 200, reviewedAgain.html);
      const findings = JSON.parse(reviewedAgain.html).report.findings.filter(missingLink);
      assert.equal(findings.length, 2);
      assert.deepEqual(new Set(findings.map(({ source }) => source.id)), new Set([cited.id, second.id]));
      assert.deepEqual(rowCap.secondPages, new Set(["/research_sources", "/research_source_link_checks"]));
    } finally {
      rowCap.claimFilter = null;
      rowCap.projectId = null;
      rowCap.secondPages.clear();
    }
  });

  await t.test("two confirmed writing requests compete for the final shared model attempt", async () => {
    // Only the disposable loopback database is permitted by this suite.
    const owner = JSON.parse(Buffer.from(userAuthorization.split(".")[1], "base64url")).sub;
    const authorization = "Bearer " + process.env.SUPABASE_SECRET_KEY;
    const url = databaseOrigin + "/research_evidence_model_usage?owner_id=eq." + owner
      + "&usage_day=eq." + new Date().toISOString().slice(0, 10);
    const seeded = await fetch(url, { method: "PATCH", headers: { Authorization: authorization,
      "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({ attempts: 59, last_started_at: new Date(Date.now() - 15_000).toISOString() }) });
    assert.equal(seeded.status, 200);
    assert.equal((await seeded.json()).length, 1);
    const quote = await request(writingApi, writingPreview);
    assert.equal(quote.status, 200, quote.html);
    const { disclosure, quote: before } = JSON.parse(quote.html);
    assert.equal(before.allowance.attempts, 1);
    assert.equal(before.allowance.warning, "attempts");
    assert.equal(before.allowance.blocked, null);
    const sent = writingRequests.length;
    const submit = () => request(writingApi, { ...writingPreview, action: "generate", id: randomUUID(),
      fingerprint: disclosure.fingerprint, consent: "selected-writing-v2" });
    const responses = await Promise.all([submit(), submit()]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 429]);
    const winner = JSON.parse(responses.find(r => r.status === 200).html).suggestion;
    const refused = responses.find(r => r.status === 429);
    assert.equal(JSON.parse(refused.headers.get("x-penpal-etta")).limit, "attempts");
    assert.equal(writingRequests.length, sent + 1);
    const after = JSON.parse((await request(writingApi, writingPreview)).html).quote;
    assert.equal(after.allowance.attempts, 0);
    assert.equal(after.allowance.blocked, "attempts");
    assert.equal(after.allowance.day, before.allowance.day - 12);
    const settings = await request("/app/settings");
    assert.equal(settings.status, 200, settings.html);
    assert.match(settings.html, /Etta request limit reached/);
    assert.equal((await request(writingApi, { action: "reject", id: winner.id })).status, 200);
  });

  await t.test("mapped Word imports preserve citations and history across every pathway and study mode", async (pathways) => {
    const mappedText = "The imported notes describe local interview procedures.";
    const skippedText = "Unselected note for an unrelated manuscript.";
    const draftText = "The saved reference informs the existing chapter";
    const original = Buffer.from(zipSync({ "word/document.xml": Buffer.from(`
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Interview notes</w:t></w:r></w:p>
        <w:p><w:r><w:t>${mappedText}</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Unrelated notes</w:t></w:r></w:p>
        <w:p><w:r><w:t>${skippedText}</w:t></w:r></w:p>
      </w:body></w:document>`) }));
    const templates = [
      { pathway: "undergraduate", heading: "Research question" },
      { pathway: "masters", heading: "Conceptual framework" },
      { pathway: "doctoral", heading: "Research problem and contribution" },
      { pathway: "paper", heading: "Background" },
    ];
    for (const { pathway, heading } of templates) {
      for (const mode of ["proposal", "completed"]) {
        await pathways.test(`${pathway} ${mode}`, async () => {
          const projectId = await createResearchProject(site, `Mapped manuscript ${pathway} ${mode}`, { pathway, mode });
          const api = `/api/projects/${projectId}`;
          const history = `${api}/revisions`;
          const initial = await request(`${history}?version=0`);
          assert.equal(initial.status, 200, initial.html);
          const { document, version } = JSON.parse(initial.html).revision;
          const headings = document.content.filter(({ type }) => type === "sectionHeading");
          assert.ok(headings.some(({ attrs }) => attrs.title === heading));
          assert.ok(headings.some(({ attrs }) => attrs.id === (mode === "proposal" ? "analysis-plan" : "results")));
          const literature = document.content.findIndex(({ type, attrs }) => type === "sectionHeading" && attrs.id === "literature");
          assert.ok(literature >= 0 && document.content[literature + 1].type === "paragraph");
          const savedSource = await request(api, save);
          assert.equal(savedSource.status, 200, savedSource.html);
          const { source: cited } = JSON.parse(savedSource.html);
          assert.equal(cited.verification, "verified");
          document.content[literature + 1].content = [{ type: "text", text: draftText + " " },
            { type: "citation", attrs: { sourceId: cited.id } }];
          const saved = await request(api, { document, version, operationId: randomUUID(), origin: "autosave" }, "PATCH");
          assert.equal(saved.status, 200, saved.html);
          const citedVersion = JSON.parse(saved.html).version;

          const archive = await request(`${api}/imports`, original, "POST", {
            "Content-Type": "application/octet-stream", "x-penpal-file-name": "interview-notes.docx",
          });
          assert.equal(archive.status, 201, archive.html);
          const { manuscript } = JSON.parse(archive.html);
          assert.equal(manuscript.state, "ready");
          assert.deepEqual(manuscript.sections.map(({ heading }) => heading), ["Interview notes", "Unrelated notes"]);
          const importPath = `${api}/imports/${manuscript.id}`;
          const originalPath = `${importPath}?download=1`;
          protectedDownloads.push(originalPath);
          const mapping = { version: citedVersion, operationId: randomUUID(),
            mapping: [{ kind: "section", id: "literature" }, { kind: "skip" }] };
          const applied = await request(importPath, mapping);
          assert.equal(applied.status, 200, applied.html);
          const { revision: imported } = JSON.parse(applied.html);
          assert.equal(imported.import_id, manuscript.id);
          assert.equal(imported.version, citedVersion + 1);
          assert.deepEqual(imported.document.content[literature + 1].content, document.content[literature + 1].content);
          assert.equal(imported.document.content[literature + 2].content[0].text, mappedText);
          assert.doesNotMatch(JSON.stringify(imported.document), /Unselected note/);

          const retry = await request(importPath, mapping);
          assert.equal(retry.status, 200, retry.html);
          assert.equal(JSON.parse(retry.html).revision.version, imported.version);
          const stale = await request(importPath, { ...mapping, operationId: randomUUID() });
          assert.equal(stale.status, 409, stale.html);

          const restored = await request(history, { version: imported.version, restoreVersion: citedVersion, operationId: randomUUID() });
          assert.equal(restored.status, 200, restored.html);
          assert.doesNotMatch(JSON.stringify(JSON.parse(restored.html).revision.document), /imported notes/);
          const prior = await request(`${history}?version=${imported.version}`);
          assert.equal(prior.status, 200, prior.html);
          assert.deepEqual(JSON.parse(prior.html).revision, imported);
          const retained = await request(originalPath);
          assert.equal(retained.status, 200, retained.html);
          assert.deepEqual(retained.bytes, original);

          const previewPath = `${api}/export?version=${imported.version}`;
          const preview = await request(previewPath);
          assert.equal(preview.status, 200, preview.html);
          const { fingerprint, referenceCount } = JSON.parse(preview.html);
          assert.equal(referenceCount, 1);
          const exported = await request(`${previewPath}&format=docx&preview=${fingerprint}`);
          assert.equal(exported.status, 200);
          assert.equal(exported.headers.get("x-penpal-revision"), String(imported.version + 1));
          const xml = Buffer.from(unzipSync(exported.bytes)["word/document.xml"]).toString("utf8");
          for (const expected of [draftText, mappedText, "(Example, 2024)", doi, 'w:anchor="PenPalRef1"']) {
            assert.ok(xml.includes(expected), `Word export includes ${expected}`);
          }
          assert.ok(!xml.includes(skippedText));
        });
      }
    }
  });

  const ownedTables = [
    ["research_projects", `id=eq.${id}`], ["research_sources", `id=eq.${source.id}`],
    ["research_project_revisions", `project_id=eq.${id}&version=eq.${version + 1}`],
    ["research_discovery_jobs", `id=eq.${jobId}`],
    ["research_datasets", `id=eq.${analysis.datasetId}&select=id`],
    ["research_analysis_runs", `id=eq.${analysis.runId}`],
    ["research_methods_revisions", `project_id=eq.${id}&version=eq.${confirmedPlan.version}`],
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
  for (const path of protectedDownloads) assert.equal((await request(path)).status, 404);
  assert.equal((await request(analysis.runPath + "&download=package")).status, 404);
  assert.equal((await request(analysis.analysisPath, analysis.settings)).status, 404);
  assert.equal((await request(`${methodsPath}?version=${confirmedPlan.version}`)).status, 404);
  assert.equal((await request(claimsApi)).status, 404);
  assert.equal((await request(writingApi, writingPreview)).status, 404);
  assert.equal((await request(writingApi)).status, 404);

  const otherId = await createResearchProject(site, "Independent survivor project");
  const otherApi = "/api/projects/" + otherId;
  const otherDownloads = [];
  await t.test("the second researcher can recover a Crossref result, cite it, analyse data and export the reviewed draft", async () => {
    const fallback = await discover(randomUUID(), { ...search, query: fallbackQuery }, otherApi);
    assert.deepEqual(fallback.coverage, { openalex: "unavailable", crossref: "searched" });
    const [result] = fallback.results;
    assert.equal(result.provider, "crossref");
    assert.equal(result.doi, doi);
    const lookup = { action: "save-doi", doi: result.doi };
    const pending = await request(otherApi, lookup);
    assert.equal(pending.status, 200, pending.html);
    const { source: partial } = JSON.parse(pending.html);
    assert.equal(partial.verification, "unavailable");
    assert.equal(partial.reference, null);
    assert.notEqual(partial.id, source.id, "The same DOI has a separate library entry per project");

    const initial = await request(otherApi + "/revisions?version=0");
    assert.equal(initial.status, 200, initial.html);
    const { document, version } = JSON.parse(initial.html).revision;
    const note = "Independent flood study notes";
    const item = document.content.find(({ type }) => type === "paragraph");
    item.attrs = { listKind: "number" };
    item.content = [
      { type: "text", text: note + " " }, { type: "citation", attrs: { sourceId: partial.id } },
    ];
    const write = () => request(otherApi, { document, version, operationId: randomUUID(), origin: "autosave" }, "PATCH");
    const blocked = await write();
    assert.equal(blocked.status, 422, blocked.html);
    assert.match(blocked.html, /verified or user-supplied source/);
    const verified = await request(otherApi, lookup);
    assert.equal(verified.status, 200, verified.html);
    const { source: recovered } = JSON.parse(verified.html);
    assert.equal(recovered.verification, "verified");
    assert.equal(recovered.id, partial.id);
    assert.equal(recovered.reference.DOI, doi);
    assert.equal(JSON.parse((await request(otherApi, save)).html).source.id, partial.id);
    const written = await write();
    assert.equal(written.status, 200, written.html);
    const revision = JSON.parse(written.html).version;
    const savedDraft = await request(otherApi + "/revisions?version=" + revision);
    assert.equal(savedDraft.status, 200);
    assert.deepEqual(JSON.parse(savedDraft.html).revision.document, document);

    const csv = Buffer.from("Measurement,Notes\n4,red\n6,green\n8,blue\n");
    const settings = await request(otherApi + "/datasets");
    assert.equal(settings.status, 200);
    assert.deepEqual(JSON.parse(settings.html).configured, { imports: true, analysis: true });
    const upload = await request(otherApi + "/datasets", csv, "POST", {
      "Content-Type": "application/octet-stream", "x-penpal-file-name": "measurements.csv",
    });
    assert.equal(upload.status, 201, upload.html);
    const { dataset } = JSON.parse(upload.html);
    const run = await verifyAnalysisRun(site, otherApi, dataset, csv, {
      parameters: { procedure: "descriptive", variables: [1] },
      columns: [{ id: 1, name: "Measurement", type: "number" }],
      rows: [[4], [6], [8]],
      verifyMetrics: (metrics) => assert.equal(metrics.mean, 6),
    });
    otherDownloads.push(run.runPath + "&download=package");
    const review = await request(otherApi + "/review");
    assert.equal(review.status, 200, review.html);
    assert.equal(JSON.parse(review.html).report.version, revision);
    const path = otherApi + "/export?version=" + revision;
    const preview = await request(path);
    assert.equal(preview.status, 200, preview.html);
    const { referenceCount, fingerprint } = JSON.parse(preview.html);
    assert.equal(referenceCount, 1);
    for (const format of ["docx", "pdf"]) {
      const download = path + "&format=" + format + "&preview=" + fingerprint;
      const response = await request(download);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("x-penpal-revision"), String(revision + 1));
      const contents = format === "docx"
        ? Buffer.from(unzipSync(response.bytes)["word/document.xml"]).toString()
        : (await extractText(new Uint8Array(response.bytes), { mergePages: true })).text.replace(/\s+/g, " ");
      if (format === "docx") assert.match(contents, /<w:numPr>/);
      else assert.match(contents, /1\.\s*Independent flood study notes/);
      for (const phrase of [note, doi, "(Example, 2024)"]) assert.ok(contents.includes(phrase), format + " includes " + phrase);
      otherDownloads.push(download);
    }
    const resumed = await request("/app/projects/" + otherId + "?view=write");
    assert.equal(resumed.status, 200);
    assert.ok(resumed.html.includes(note) && resumed.html.includes(doi));
    assert.ok(!resumed.html.includes(claimText));

    // The researcher can compare a linked table, but a reference to the first
    // researcher's run must behave exactly like an unavailable run.
    const amended = structuredClone(document);
    amended.content.push(
      { type: "manuscriptTable", attrs: { firstRowHeader: true, caption: "Descriptive statistics · Run " + run.runId,
        rows: [["Statistic", "Value"], ["Mean", "999"]] } },
      { type: "paragraph", content: [{ type: "text", text: "Analysis run " + run.runId + " · Descriptive statistics · Original dataset settings" }] },
      { type: "paragraph", content: [{ type: "text", text: "Analysis run " + analysis.runId + " · Descriptive statistics · Original dataset settings" }] },
    );
    const change = await request(otherApi, { document: amended, version: revision, operationId: randomUUID(), origin: "autosave" }, "PATCH");
    assert.equal(change.status, 200, change.html);
    const check = await request(otherApi + "/review");
    assert.equal(check.status, 200, check.html);
    const results = JSON.parse(check.html).report.findings.filter(item => item.reportedResult && item.severity === "critical");
    assert.deepEqual(results.map(item => [item.reportedResult.ordinal, item.title]), [
      [1, "Reported table differs from the saved run"], [2, "Reported result cannot be verified"],
    ]);
    const changedPath = otherApi + "/export?version=" + JSON.parse(change.html).version;
    const updated = JSON.parse((await request(changedPath)).html);
    assert.equal(updated.readiness.eligible, false);
    const reportPath = changedPath + "&format=readiness&preview=" + updated.fingerprint;
    assert.equal((await request(reportPath + "&ready=1")).status, 422);
    const draftReport = await request(reportPath);
    assert.equal(draftReport.status, 200);
    assert.match(draftReport.html, /Reported table differs from the saved run/);
    assert.match(draftReport.html, /Reported result cannot be verified/);
    otherDownloads.push(run.runPath + "&download=selected", reportPath);
  });

  await t.test("25 concurrent accounts can read and finish literature searches", async (perf) => {
    await measureResearchPerformance(perf, async (number) => {
      const client = site.newClient();
      await signIn(`researcher-${number}@penpal.example.test`, "Confirm your PenPal email address", client);
      return { client, projectId: await createResearchProject(client, `Concurrency test project ${number}`) };
    });
  });

  await t.test("the original researcher can resume the cited manuscript, methods and saved analysis", async () => {
    await signIn(email, "Your PenPal sign-in code");
    for (const path of [otherApi + "/review", otherApi + "/discovery", ...otherDownloads]) {
      assert.equal((await request(path)).status, 404, "The first researcher cannot access the second project");
    }
    const reopened = await request(`${projectPath}?view=write`);
    assert.equal(reopened.status, 200);
    assert.ok(reopened.html.includes("Cited references") && reopened.html.includes("Example, A."));
    const evidence = await request(claimsApi);
    assert.equal(evidence.status, 200, evidence.html);
    assert.deepEqual(JSON.parse(evidence.html).assessments, [savedClaim]);
    const savedAnalysis = await request(analysis.runPath);
    assert.equal(savedAnalysis.status, 200);
    const { run } = JSON.parse(savedAnalysis.html);
    assert.equal(run.result.metrics.mean, 2);
    const methods = await request(methodsPath);
    assert.equal(methods.status, 200, methods.html);
    const { revision: reopenedPlan } = JSON.parse(methods.html);
    assert.deepEqual(reopenedPlan, confirmedPlan);
    assert.deepEqual(run.manifest.columns.map(({ name }) => name), [reopenedPlan.plan.rows[0].variable]);
    const packageResponse = await request(analysis.runPath + "&download=package");
    assert.equal(packageResponse.status, 200);
    assert.deepEqual(JSON.parse(Buffer.from(unzipSync(packageResponse.bytes)["job.json"])).rows, [[1], [2], [3]]);
  });

  await t.test("a published DOI upgrades the existing source and keeps its DOI in the saved bibliography", async () => {
    const aliasProject = await createResearchProject(site, "Published DOI project");
    const path = `/api/projects/${aliasProject}`;
    const input = { action: "save-doi", doi: publishedDoi };
    const initial = await request(path, input);
    assert.equal(initial.status, 200, initial.html);
    const initialSource = JSON.parse(initial.html).source;
    assert.equal(initialSource.verification, "conflict");
    assert.equal(initialSource.workId, null);

    markCopyPublished();
    const response = await request(path, input);
    assert.equal(response.status, 200, response.html);
    const published = JSON.parse(response.html).source;
    assert.equal(published.id, initialSource.id);
    assert.equal(published.verification, "verified");
    assert.equal(published.reference.DOI, publishedDoi);
    assert.equal(published.workId, workId);
    const repeated = await request(path, input);
    assert.equal(JSON.parse(repeated.html).source.id, published.id);

    const alternate = await request(projectApi, input);
    assert.equal(alternate.status, 409, alternate.html);
    const stored = await select("research_projects", `id=eq.${aliasProject}&select=draft,draft_version`);
    const [{ draft: document, draft_version: version }] = await stored.json();
    document.content.find(({ type }) => type === "paragraph").content = [
      { type: "citation", attrs: { sourceId: published.id } },
    ];
    const committed = await request(path, { document, version, operationId: randomUUID(), origin: "autosave" }, "PATCH");
    assert.equal(committed.status, 200, committed.html);
    const reopened = await request(`/app/projects/${aliasProject}?view=write`);
    assert.equal(reopened.status, 200, reopened.html);
    assert.ok(reopened.html.includes(publishedDoi), "The bibliography retains the DOI that the researcher entered");
  });

  await t.test("private exports and deletion receipts remain scoped through an interrupted account removal", async () => {
    const other = site.newClient();
    await signIn("another-researcher@penpal.example.test", "Your PenPal sign-in code", other);
    assert.equal((await other.request(otherApi + "/review")).status, 200);
    const secondSession = site.newClient();
    await delay(1100);
    await signIn(email, "Your PenPal sign-in code", secondSession);
    await verifyPrivacyLifecycle({
      site, secondSession, email, other, otherId, id, source, evidenceQuote, analysis, datasetCsv, deletion,
      readCodeEmail: () => readMessage(email, seen),
    });
  });
});
