import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import { startEmailCodeSite } from "./support/email-code-site.mjs";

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

function assertCodeMessage(html, expected) {
  const input = html.match(/<input\b[^>]*\bname="code"[^>]*>/i)?.[0];
  const description = input?.match(/\baria-describedby="([^"]+)"/)?.[1];
  assert.ok(description, "The verification field identifies its instructions");
  const notice = [...html.matchAll(/<p\b([^>]*)>([^<]*)<\/p>/gi)]
    .find(([, attributes]) => attributes.includes('id="' + description + '"'));
  assert.match(notice?.[1] ?? "", /\brole="status"/);
  assert.match(notice[1], /\baria-atomic="true"/);
  assert.ok(notice[2].includes(expected), "The code field describes the current sign-in step");
}

function fixtureSession() {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({ sub: user.id, email, aud: user.aud, role: user.role,
    is_anonymous: false, exp: Math.floor(Date.now() / 1000) + 3600 });
  const signature = createHmac("sha256", "local-fixture").update(header + "." + payload).digest("base64url");
  return { access_token: [header, payload, signature].join("."), refresh_token: "fixture-refresh",
    expires_in: 3600, token_type: "bearer", user };
}

test("an accepted email code opens the protected workspace and persists on reload", { timeout: 30_000 }, async (t) => {
  let codeRequests = 0;
  let verificationAttempts = 0;
  let signOuts = 0;
  const auth = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const respond = (status, value) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.method === "POST" && ["/auth/v1/otp", "/auth/v1/verify"].includes(url.pathname)) {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const input = JSON.parse(raw);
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
    if (request.headers.authorization?.startsWith("Bearer eyJ")) {
      if (request.method === "POST" && url.pathname === "/auth/v1/logout") {
        assert.equal(url.searchParams.get("scope"), "local");
        signOuts++;
        return response.writeHead(204).end();
      }
      if (url.pathname === "/auth/v1/user") return respond(200, user);
      if (url.pathname === "/rest/v1/research_projects") return respond(200, []);
    }
    respond(404, { msg: "Unknown fixture route" });
  });

  const { request, submit, signOut } = await startEmailCodeSite(t, auth);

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
  const accepted = await submit(page, { email, intent: "verify", code });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.location, "/app");
  assert.equal(verificationAttempts, 2);
  for (const visit of ["initial visit", "reload"]) {
    const workspace = await request("/app");
    assert.equal(workspace.status, 200);
    assert.ok(workspace.html.includes("Your projects"), "The signed-in workspace loads on " + visit);
  }
  await signOut();
  assert.equal(signOuts, 1);
});
