import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import next from "next";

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

function fixtureSession() {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({ sub: user.id, email, aud: user.aud, role: user.role,
    is_anonymous: false, exp: Math.floor(Date.now() / 1000) + 3600 });
  const signature = createHmac("sha256", "local-fixture").update(header + "." + payload).digest("base64url");
  return { access_token: [header, payload, signature].join("."), refresh_token: "fixture-refresh",
    expires_in: 3600, token_type: "bearer", user };
}

async function listen(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return "http://127.0.0.1:" + server.address().port;
}

function unescapeAttribute(value) {
  return value.replace(/&quot;/g, '"').replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

test("an accepted email code opens the protected workspace and persists on reload", { timeout: 30_000 }, async (t) => {
  let codeRequests = 0;
  let verificationAttempts = 0;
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
      if (url.pathname === "/auth/v1/user") return respond(200, user);
      if (url.pathname === "/rest/v1/research_projects") return respond(200, []);
    }
    respond(404, { msg: "Unknown fixture route" });
  });

  process.env.NEXT_PUBLIC_SUPABASE_URL = await listen(t, auth);
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "fixture-publishable";
  process.env.NODE_ENV = "production";
  const app = next({ dev: false });
  t.after(() => app.close());
  const origin = await listen(t, createServer(app.getRequestHandler()));
  process.env.APP_URL = origin;
  await app.prepare();

  const cookies = new Map();
  async function request(path, form) {
    const headers = new Headers();
    headers.set("cookie", [...cookies].map(([key, value]) => key + "=" + value).join("; "));
    if (form) headers.set("origin", origin);
    const response = await fetch(origin + path, {
      method: form ? "POST" : "GET", body: form, headers, redirect: "manual",
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      const delimiter = pair.indexOf("=");
      cookies.set(pair.slice(0, delimiter), pair.slice(delimiter + 1));
    }
    return { status: response.status, location: response.headers.get("location"), html: await response.text() };
  }

  async function submit(page, fields) {
    const form = new FormData();
    for (const [input] of page.html.matchAll(/<input\b[^>]*>/g)) {
      const name = input.match(/\bname="([^"]+)"/)?.[1];
      if (name?.startsWith("$ACTION_")) {
        form.append(name, unescapeAttribute(input.match(/\bvalue="([^"]*)"/)?.[1] ?? ""));
      }
    }
    assert.ok([...form.keys()].some((key) => key.startsWith("$ACTION_REF_")), "Login has a server action");
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    return request("/login", form);
  }

  assert.equal((await request("/app")).location, "/login");
  let page = await submit(await request("/login"), { email });
  assert.equal(page.status, 200);
  assert.ok(/autocomplete="one-time-code"/i.test(page.html), "The code input supports OTP autofill");
  assert.equal(codeRequests, 1);

  page = await submit(page, { email, intent: "verify", code: "999999" });
  assert.ok(page.html.includes("Check your latest email"), "A rejected code offers recovery");
  assert.equal((await request("/app")).location, "/login");

  page = await submit(page, { email, intent: "resend" });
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
});
