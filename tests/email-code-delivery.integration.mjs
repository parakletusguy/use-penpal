import assert from "node:assert/strict";
import { createServer, request as sendRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { startEmailCodeSite } from "./support/email-code-site.mjs";

const previewOrigin = process.env.PENPAL_TEST_PREVIEW_ORIGIN;
const inboxOrigin = process.env.PENPAL_TEST_INBOX_ORIGIN;
const authOrigin = process.env.PENPAL_TEST_AUTH_ORIGIN;
const productionOrigin = "https://production.penpal.example.test";

function createAuthGateway() {
  return createServer((request, response) => {
    const incoming = new URL(request.url, "http://127.0.0.1");
    if (incoming.pathname === "/rest/v1/research_projects" && request.headers.authorization?.startsWith("Bearer eyJ")) {
      // Project storage is outside this test. Auth and session verification use GoTrue.
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end("[]");
    }
    if (!incoming.pathname.startsWith("/auth/v1/")) return response.writeHead(404).end();

    const target = new URL(authOrigin);
    target.pathname = incoming.pathname.slice("/auth/v1".length);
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

test("Supabase Auth sends preview codes for new and confirmed accounts and preserves production links", { timeout: 45_000 }, async (t) => {
  assert.ok(authOrigin && inboxOrigin && previewOrigin, "Run tests/fixtures/supabase-auth/run.sh");
  const { request, submit, clearSession } = await startEmailCodeSite(t, createAuthGateway(), previewOrigin);
  const email = "researcher@penpal.example.test";
  const seen = new Set();

  for (const heading of ["Confirm your PenPal email address", "Your PenPal sign-in code"]) {
    clearSession();
    assert.equal((await request("/app")).location, "/login");
    const page = await submit(await request("/login"), { email });
    assert.equal(page.status, 200);
    assert.ok(page.html.includes("one-time-code"), "PenPal offers the code field");
    const body = await readMessage(email, seen);
    assert.ok(body.includes(heading), "Supabase used the expected preview email template");
    assert.ok(!/\bhref\s*=/i.test(body), "Preview email has no clickable sign-in link");
    const code = body.match(/>(\d{6})<\/span>/)?.[1];
    assert.ok(code, "Mailpit received a six-digit code from Supabase Auth");
    const accepted = await submit(page, { email, intent: "verify", code });
    assert.equal(accepted.status, 303);
    assert.equal(accepted.location, "/app");
    for (const visit of ["initial visit", "reload"]) {
      const workspace = await request("/app");
      assert.equal(workspace.status, 200);
      assert.ok(workspace.html.includes("Your projects"), "Signed-in workspace opens on " + visit);
    }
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
});
