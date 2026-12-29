import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { listen, startEmailCodeSite } from "./support/email-code-site.mjs";

const email = "penpal@example.test";
const code = "012345";
const user = {
  id: "8a2f72d4-1fb8-465e-b02e-f6b166ef2cfd",
  email,
  aud: "authenticated",
  role: "authenticated",
  app_metadata: {},
  user_metadata: {},
  created_at: "2026-01-01T00:00:00Z",
};

function assertCodeMessage(html, expected, address = email) {
  const input = html.match(/<input\b[^>]*\bname="code"[^>]*>/i)?.[0];
  const description = input?.match(/\baria-describedby="([^"]+)"/)?.[1];
  assert.ok(description, "The verification field identifies its instructions");
  const [recipientId, messageId] = description.split(" ");
  assert.ok(recipientId && messageId && recipientId !== messageId);
  const recipient = [...html.matchAll(/<p\b([^>]*)>Signing in as <strong>([^<]+)<\/strong><\/p>/gi)]
    .find(([, attributes]) => attributes.includes('id="' + recipientId + '"'));
  assert.equal(recipient?.[2], address, "The code field identifies the selected inbox");
  assert.match(html, /<summary>Can’t find the code\?<\/summary>/);
  assert.match(html, /Check that your inbox matches the address above/);
  const notice = [...html.matchAll(/<p\b([^>]*)>([^<]*)<\/p>/gi)]
    .find(([, attributes]) => attributes.includes('id="' + messageId + '"'));
  assert.match(notice?.[1] ?? "", /\brole="status"/);
  assert.match(notice[1], /\baria-atomic="true"/);
  assert.ok(notice[2].includes(expected), "The code field describes the current sign-in step");
}

function fixtureSession(expired = false) {
  const expiresAt = Math.floor(Date.now() / 1000) + (expired ? -1 : 3600);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({ sub: user.id, email, aud: user.aud, role: user.role,
    is_anonymous: false, exp: expiresAt });
  const signature = createHmac("sha256", "local-fixture").update(header + "." + payload).digest("base64url");
  return { access_token: [header, payload, signature].join("."), refresh_token: "fixture-refresh",
    expires_in: 3600, expires_at: expiresAt, token_type: "bearer", user };
}

test("an accepted email code opens the protected workspace and persists on reload", { timeout: 30_000 }, async (t) => {
  const project = "8ec7e4fc-520a-46eb-b427-2a218c5b5e3e";
  const otpRequests = [];
  const pilotReads = [];
  let pilotWrites = 0;
  let enrollment = null;
  let codeRequests = 0;
  let verificationAttempts = 0;
  let signOuts = 0;
  let refreshes = 0;
  let revoked = false;
  const datasetWrites = [];
  const auth = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const respond = (status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.method === "POST" && ["/auth/v1/otp", "/auth/v1/verify", "/auth/v1/token"].includes(url.pathname)) {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const input = JSON.parse(raw);
      if (url.pathname === "/auth/v1/token") {
        refreshes++;
        assert.equal(url.searchParams.get("grant_type"), "refresh_token");
        assert.equal(input.refresh_token, "fixture-refresh");
        return revoked
          ? respond(400, { code: "refresh_token_not_found", msg: "The session has ended" })
          : respond(200, fixtureSession());
      }
      if (url.pathname === "/auth/v1/verify" && input.type === "email" && input.token_hash === "fixture-link") {
        return respond(200, fixtureSession(true));
      }
      if (url.pathname === "/auth/v1/otp") otpRequests.push([input.email, input.create_user]);
      if (input.email !== email) return respond(400, { msg: "Unexpected fixture email" });
      if (url.pathname === "/auth/v1/otp") {
        if (url.searchParams.get("redirect_to") !== process.env.APP_URL + "/auth/callback") {
          return respond(400, { msg: "Unexpected callback" });
        }
        codeRequests += 1;
        return respond(200, {});
      }
      verificationAttempts += 1;
      return input.type === "email" && input.token === code
        ? respond(200, fixtureSession())
        : respond(403, { code: "otp_expired", msg: "Invalid code" });
    }
    if (url.pathname === "/rest/v1/rpc/update_research_pilot" && request.method === "POST") {
      pilotWrites++;
      return respond(200, "saved");
    }
    if (url.pathname === "/rest/v1/rpc/read_research_pilot" && request.method === "POST") {
      if (request.headers.authorization !== "Bearer fixture-writer") return respond(403, {});
      let raw = "";
      for await (const chunk of request) raw += chunk;
      pilotReads.push(JSON.parse(raw).p_owner_id);
      return respond(200, enrollment);
    }
    if (url.pathname === "/rest/v1/research_datasets" && request.method === "POST") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const row = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      datasetWrites.push(row);
      return respond(201, { id: user.id, file_name: row.file_name, sha256: row.sha256 });
    }
    if (request.headers.authorization?.startsWith("Bearer eyJ")) {
      if (request.method === "POST" && url.pathname === "/auth/v1/logout") {
        assert.equal(url.searchParams.get("scope"), "local");
        signOuts++;
        return response.writeHead(204).end();
      }
      if (url.pathname === "/auth/v1/user") return respond(200, user);
      if (url.pathname === "/rest/v1/research_projects") {
        return respond(200, url.searchParams.get("id") === "eq." + project ? [{ id: project }] : []);
      }
      if (url.pathname === "/rest/v1/research_sources") return respond(200, [{ id: user.id }]);
      if (url.pathname === "/rest/v1/research_source_texts") {
        response.setHeader("Content-Range", "*/0");
        return respond(200, []);
      }
      if (url.pathname === "/rest/v1/research_datasets") return respond(200, []);
    }
    respond(404, { msg: "Unknown fixture route" });
  });

  delete process.env.PENPAL_REGISTRATION_MODE;
  process.env.PENPAL_PILOT_ENABLED = "0";
  const { request, submit, signOut, newClient } = await startEmailCodeSite(t, auth);

  assert.equal((await request("/app")).location, "/login");
  const login = await request("/login");
  assert.match(login.html, /<p\b[^>]*role="status"[^>]*><\/p>/, "An empty live region precedes email errors");
  const failed = await submit(login, { email: "unavailable@example.test" });
  assert.match(failed.html, /<p\b[^>]*role="status"[^>]*>[^<]*send a sign-in code[^<]*<\/p>/);
  let page = await submit(failed, { email });
  assert.equal(page.status, 200);
  assert.ok(/autocomplete="one-time-code"/i.test(page.html), "The code input supports OTP autofill");
  assertCodeMessage(page.html, "Check your inbox for a six-digit sign-in code.");
  assert.equal(codeRequests, 1);

  const reloaded = await request("/login");
  const resume = reloaded.html.match(/<button\b([^>]*)>I already have a code<\/button>/)?.[1] ?? "";
  assert.match(resume, /\bname="intent"/);
  assert.match(resume, /\bvalue="use-code"/);
  const invalidEmail = await submit(reloaded, { email: "invalid", intent: "use-code" });
  assert.match(invalidEmail.html, /Enter a valid email address/);
  page = await submit(invalidEmail, { email, intent: "use-code" });
  assertCodeMessage(page.html, "Enter the six-digit code from your latest PenPal email.");
  assert.equal(codeRequests, 1, "Opening a delivered code does not send a replacement");
  assert.equal(verificationAttempts, 0);
  assert.equal((await request("/app")).location, "/login");

  const field = page.html.match(/<input\b[^>]*\bname="code"[^>]*>/i)?.[0] ?? "";
  assert.match(field, /pattern="\[0-9\]\{6\}"/i);
  assert.doesNotMatch(field, /maxlength="6"/i, "Pasting a longer code must not silently verify its first six digits");
  for (const invalid of [code + "78", "12345", "12345a"]) {
    page = await submit(page, { email, intent: "verify", code: invalid });
    assertCodeMessage(page.html, invalid.length > 6 ? "Do not shorten" : "Enter the six-digit code");
    assert.equal(verificationAttempts, 0, "Invalid formats never reach the provider");
    assert.equal((await request("/app")).location, "/login");
  }

  page = await submit(page, { email, intent: "verify", code: "999999" });
  assertCodeMessage(page.html, "Check your latest email");
  assert.equal((await request("/app")).location, "/login");

  page = await submit(page, { email, intent: "resend" });
  assertCodeMessage(page.html, "Check your inbox for a six-digit sign-in code.");
  assert.equal(codeRequests, 2);
  assert.deepEqual(otpRequests.slice(-2), [[email, true], [email, true]]);
  const accepted = await submit(page, { email, intent: "verify", code });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.location, "/app");
  assert.match(accepted.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(verificationAttempts, 2);
  for (const visit of ["initial visit", "reload"]) {
    const workspace = await request("/app");
    assert.equal(workspace.status, 200);
    assert.ok(workspace.html.includes("Your projects"), "The signed-in workspace loads on " + visit);
  }
  await t.test("source uploads preserve file bytes for scanning and reject unavailable or mismatched checks", async t => {
    const path = "/api/projects/" + project + "/sources/" + user.id + "/text";
    const file = {
      id: user.id, kind: "excerpt", locator: "p. 4", body: "\uFEFFRésumé\r\nsecond line\r\n",
      origin: { kind: "text-file", fileName: "field-notes.txt" }, originUrl: null,
      rightsBasis: "owner", rightsNote: null, attestation: "source-text-v1",
    };
    const original = process.env;
    const scanned = [];
    try {
      process.env = { ...original, PENPAL_UPLOAD_SCANNER_URL: "", VERCEL: "0" };
      const listing = await request(path);
      assert.deepEqual(JSON.parse(listing.html), { texts: [], uploadsConfigured: false });
      const unavailable = await request(path, file);
      assert.equal(unavailable.status, 503);
      assert.match(unavailable.html, /safety scan/);
      process.env.PENPAL_UPLOAD_SCANNER_TOKEN = "s".repeat(32);
      process.env.PENPAL_UPLOAD_SCANNER_URL = await listen(t, createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        scanned.push(bytes);
        const hash = createHash("sha256").update(bytes).digest("hex");
        res.writeHead(scanned.length === 1 ? 204 : 422, {
          "x-penpal-upload-sha256": scanned.length === 1 ? "0".repeat(64) : hash,
        }).end();
      }));
      assert.equal((await request(path, { ...file, attestation: null })).status, 400);
      assert.equal((await request(path, { ...file, body: "x" + " ".repeat(400003) })).status, 413);
      assert.equal((await request(path.replace(project, user.id), file)).status, 404);
      assert.equal(scanned.length, 0);
      const mismatch = await request(path, file);
      assert.equal(mismatch.status, 503);
      assert.match(mismatch.html, /safety scan/);
      const blocked = await request(path, file);
      assert.equal(blocked.status, 422);
      assert.match(blocked.html, /blocked by PenPal/);
      assert.deepEqual(scanned, [Buffer.from(file.body), Buffer.from(file.body)]);
    } finally {
      process.env = original;
    }
  });
  await t.test("dataset checks keep unconfigured imports closed and disclose only flags to the owner", async () => {
    const path = "/api/projects/" + project + "/datasets";
    const original = process.env;
    try {
      process.env = { ...original, PENPAL_UPLOAD_SCANNER_URL: "", PENPAL_ANALYSIS_WORKER_URL: "", PENPAL_JAMOVI_WORKER_URL: "" };
      const unavailable = await request(path);
      assert.equal(unavailable.status, 200, unavailable.html);
      assert.deepEqual(JSON.parse(unavailable.html), { datasets: [], next: null, configured: { imports: false, analysis: false } });
      // A configured endpoint alone must never enable unreproducible runs.
      process.env.PENPAL_JAMOVI_WORKER_URL = "https://jamovi.example.test/run";
      process.env.PENPAL_JAMOVI_WORKER_TOKEN = "z".repeat(32);
      process.env.PENPAL_JAMOVI_RUNNER_SHA256 = "0".repeat(64);
      const mismatch = await request(path);
      assert.deepEqual(JSON.parse(mismatch.html).configured, { imports: false, analysis: false });
      assert.doesNotMatch(mismatch.html, /jamovi\.example|z{32}/);
      const blocked = await request(path, Buffer.from("x\n1"), "POST", {
        "content-type": "application/octet-stream", "x-penpal-file-name": "test.csv",
      });
      assert.equal(blocked.status, 503);
      assert.match(blocked.html, /imports are paused/);
      process.env.PENPAL_UPLOAD_SCANNER_URL = "https://scanner.example.test/scan";
      process.env.PENPAL_UPLOAD_SCANNER_TOKEN = "x".repeat(32);
      const scanner = await request(path);
      assert.deepEqual(JSON.parse(scanner.html).configured, { imports: true, analysis: false });
      assert.doesNotMatch(scanner.html, /scanner\.example|x{32}/);
      assert.equal((await request(path.replace(project, user.id))).status, 404);
    } finally {
      process.env = original;
    }
  });
  await t.test("a scanner outage leaves the dataset unsaved until a verified retry", async t => {
    const original = process.env;
    const csv = Buffer.from("class_size,assessment_score\n15,72\n25,68\n");
    const hash = createHash("sha256").update(csv).digest("hex");
    const scans = [];
    const scanner = await listen(t, createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      scans.push(Buffer.concat(chunks));
      if (scans.length === 1) return res.writeHead(404).end("private upstream diagnostics");
      res.writeHead(204, { "x-penpal-upload-sha256": hash }).end();
    }));
    try {
      process.env = { ...original, VERCEL: "0", SUPABASE_SECRET_KEY: "fixture-writer",
        PENPAL_UPLOAD_SCANNER_URL: scanner, PENPAL_UPLOAD_SCANNER_TOKEN: "x".repeat(32) };
      const upload = () => request("/api/projects/" + project + "/datasets", csv, "POST", {
        "content-type": "application/octet-stream", "x-penpal-file-name": "scores.csv",
      });
      const outage = await upload();
      assert.equal(outage.status, 503);
      assert.match(outage.html, /safety scan/);
      assert.doesNotMatch(outage.html, /private upstream diagnostics|127\.0\.0\.1|x{32}/);
      assert.match(outage.headers.get("cache-control"), /private, no-store/);
      assert.deepEqual(scans, [csv]);
      assert.equal(datasetWrites.length, 0);
      const retry = await upload();
      assert.equal(retry.status, 201, retry.html);
      assert.equal(JSON.parse(retry.html).dataset.sha256, hash);
      assert.deepEqual(scans, [csv, csv]);
      assert.equal(datasetWrites.length, 1);
      assert.equal(datasetWrites[0].project_id, project);
      assert.equal(datasetWrites[0].owner_id, user.id);
      assert.equal(datasetWrites[0].original, "\\x" + csv.toString("hex"));
    } finally {
      process.env = original;
    }
  });
  await signOut();
  assert.equal((await request("/api/projects/" + project + "/datasets")).status, 401);
  assert.equal(signOuts, 1);
  assert.equal(refreshes, 0, "A fresh session does not require renewal");

  await t.test("a benchmark without a registration setting limits requests to returning accounts", async () => {
    const original = process.env;
    try {
      process.env = { ...original, VERCEL_URL: "penpal-academic-benchmark-82zu1toh7-example-team.vercel.app",
        PENPAL_PILOT_ENABLED: "0" };
      delete process.env.PENPAL_REGISTRATION_MODE;
      const client = newClient();
      const login = await client.request("/login");
      assert.match(login.html, /limited to existing PenPal accounts/);
      const before = otpRequests.length;
      const unknown = "unknown@example.test";
      const neutral = "If this address has a PenPal account, check your inbox for a six-digit code.";
      const first = await client.submit(login, { email: unknown, shouldCreateUser: "true" });
      assertCodeMessage(first.html, neutral, unknown);
      assert.doesNotMatch(first.html, /Unexpected fixture email|couldn.t send a sign-in code/);
      assert.equal((await client.request("/app")).location, "/login");
      const changed = await client.submit(first, { email: unknown, intent: "change-email" });
      const known = await client.submit(changed, { email });
      assertCodeMessage(known.html, neutral);
      const resent = await client.submit(known, { email, intent: "resend" });
      assertCodeMessage(resent.html, neutral);
      assert.deepEqual(otpRequests.slice(before), [[unknown, false], [email, false], [email, false]]);
      const accepted = await client.submit(resent, { email, intent: "verify", code });
      assert.equal(accepted.location, "/app");
    } finally {
      process.env = original;
    }
  });

  await t.test("an active pilot closes both login paths without looking up invitations before sign-in", async () => {
    const original = process.env;
    const readsBefore = pilotReads.length;
    try {
      process.env = { ...original, PENPAL_PILOT_ENABLED: "1" };
      for (const path of ["/login", "/login?destination=pilot"]) {
        if (path === "/login") process.env.PENPAL_REGISTRATION_MODE = "open";
        else delete process.env.PENPAL_REGISTRATION_MODE;
        const client = newClient();
        const before = otpRequests.length;
        const login = await client.request(path);
        assert.match(login.html, /limited to existing PenPal accounts/);
        const fields = path === "/login" ? {} : { destination: "pilot" };
        const unknown = "unknown@example.test";
        const sent = await client.submit(login, { ...fields, email: unknown, shouldCreateUser: "true" }, { path });
        const neutral = "If this address has a PenPal account, check your inbox for a six-digit code.";
        assertCodeMessage(sent.html, neutral, unknown);
        const resent = await client.submit(sent, { ...fields, email: unknown, intent: "resend" }, { path });
        assertCodeMessage(resent.html, neutral, unknown);
        assert.deepEqual(otpRequests.slice(before), [[unknown, false], [unknown, false]]);
      }
      assert.equal(pilotReads.length, readsBefore);
    } finally {
      process.env = original;
    }
  });

  await t.test("existing accounts can follow pilot links without exposing registration or granting an invitation", async () => {
    const original = process.env;
    try {
      process.env = { ...original, PENPAL_REGISTRATION_MODE: "existing-only",
        SUPABASE_SECRET_KEY: "fixture-writer", PENPAL_PILOT_ENABLED: "1" };
      const pilot = "/app/settings/pilot";
      const path = "/login?destination=pilot";
      const client = newClient();
      assert.equal((await client.request(pilot)).location, path);
      const login = await client.request(path);
      assert.match(login.html, /email address on your TRCA pilot invitation/);
      assert.match(login.html, /limited to existing PenPal accounts/);
      assert.match(login.html, /aria-describedby="sign-in-guidance"/);
      const proceed = (page, fields) => {
        assert.match(page.html, /<input\b[^>]*name="destination"[^>]*value="pilot"/);
        return client.submit(page, { destination: "pilot", email, ...fields }, { path });
      };
      const unknown = "unknown@example.test";
      const neutral = "If this address has a PenPal account, check your inbox for a six-digit code.";
      const before = otpRequests.length;
      const unknownStep = await proceed(login, { email: unknown, shouldCreateUser: "true" });
      assertCodeMessage(unknownStep.html, neutral, unknown);
      assert.doesNotMatch(unknownStep.html, /Unexpected fixture email|couldn’t send a sign-in code/);
      assert.equal((await client.request(pilot)).location, path);
      const changed = await proceed(unknownStep, { email: unknown, intent: "change-email" });
      const sent = await proceed(changed, {});
      assertCodeMessage(sent.html, neutral);
      const resent = await proceed(sent, { intent: "resend" });
      assertCodeMessage(resent.html, neutral);
      const resumed = await proceed(await client.request(path), { intent: "use-code" });
      assertCodeMessage(resumed.html, "Enter the six-digit code from your latest PenPal email.");
      assert.deepEqual(otpRequests.slice(before), [[unknown, false], [email, false], [email, false]]);
      const accepted = await proceed(resumed, { intent: "verify", code });
      assert.equal(accepted.location, pilot);
      assert.equal((await client.request(path)).location, pilot);
      assert.equal((await client.request("/login?destination=https://example.test")).location, "/app");
      const notInvited = await client.request(pilot);
      assert.match(notInvited.html, /available by invitation/);
      assert.match(notInvited.html, /href="\/app">Your projects/);
      assert.doesNotMatch(notInvited.html, />Join pilot</);
      enrollment = { cohort: "trca-january", status: "invited", consentedAt: null, rating: null, canRate: false,
        opensAt: "2027-01-01T00:00:00Z", closesAt: "2027-02-01T00:00:00Z" };
      const invited = await client.request(pilot);
      assert.match(invited.html, /name="consent"/);
      assert.match(invited.html, />Join pilot</);
      assert.ok(invited.html.includes('name="expectedOwnerId" value="' + user.id + '"'));
      const stale = await client.submit(invited, { action: "join", consent: "on", version: "trca-pilot-v1",
        expectedOwnerId: "c38349ff-fac3-4a84-b075-d066371b40df" }, { path: pilot, field: "consent" });
      assert.match(stale.html, /The signed-in account changed/);
      assert.equal(pilotWrites, 0, "No enrollment changes after an account switch");
      process.env.PENPAL_PILOT_ENABLED = "0";
      enrollment = { ...enrollment, status: "participating", consentedAt: "2027-01-02T00:00:00Z" };
      const paused = await client.request(pilot);
      assert.match(paused.html, />Withdraw from pilot</);
      assert.doesNotMatch(paused.html, />Join pilot</);
      assert.deepEqual(pilotReads, [user.id, user.id, user.id, user.id]);
    } finally {
      process.env = original;
      enrollment = null;
    }
  });

  await t.test("invalid registration settings block sending but preserve existing codes and safe redirects", async () => {
    const original = process.env;
    try {
      process.env = { ...original, PENPAL_REGISTRATION_MODE: "closed-by-typo" };
      const client = newClient();
      const before = otpRequests.length;
      const login = await client.request("/login");
      const blocked = await client.submit(login, { email });
      assert.match(blocked.html, /New codes are temporarily unavailable/);
      process.env.PENPAL_PILOT_ENABLED = "1";
      const resumed = await client.submit(blocked, { email, intent: "use-code" });
      const resend = await client.submit(resumed, { email, intent: "resend" });
      assertCodeMessage(resend.html, "New codes are temporarily unavailable");
      assert.equal(otpRequests.length, before);
      const signedIn = await client.submit(resend, { email, intent: "verify", code, destination: "//example.test" });
      assert.equal(signedIn.location, "/app");
    } finally {
      process.env = original;
    }
  });

  const callback = "/auth/callback?token_hash=fixture-link&type=email";
  await t.test("the compatibility callback and renewed session stay private across reloads", async () => {
    const invalid = await request("/auth/callback?token_hash=invalid&type=email");
    assert.equal(invalid.location, "/login?expired=1");
    assert.equal(invalid.headers.get("referrer-policy"), "no-referrer");
    assert.match(invalid.headers.get("cache-control") ?? "", /no-store/);
    assert.equal((await request("/app")).location, "/login");

    const signedIn = await request(callback);
    assert.equal(signedIn.status, 307);
    assert.equal(signedIn.location, "/app");
    assert.equal(signedIn.headers.get("referrer-policy"), "no-referrer");
    assert.ok(signedIn.headers.getSetCookie().length > 0);
    const renewed = await request("/app");
    assert.equal(renewed.status, 200);
    assert.ok(renewed.headers.getSetCookie().length > 0);
    for (const { headers } of [signedIn, renewed]) {
      assert.match(headers.get("cache-control") ?? "", /private/);
      assert.match(headers.get("cache-control") ?? "", /no-store/);
      assert.equal(headers.get("pragma"), "no-cache");
      assert.equal(headers.get("expires"), "0");
    }
    assert.equal((await request("/app")).status, 200);
    assert.equal(refreshes, 1, "The next page uses the new session without another refresh");
    await signOut();
  });

  await t.test("a revoked session returns to login and stops refreshing", async () => {
    revoked = true;
    assert.equal((await request(callback)).location, "/app");
    const before = refreshes;
    assert.equal((await request("/app")).location, "/login");
    assert.equal((await request("/app/new")).location, "/login");
    assert.equal(refreshes, before + 1, "The revoked session was cleared");
    assert.equal((await request("/login")).status, 200);
  });
});
