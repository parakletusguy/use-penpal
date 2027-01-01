import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import next from "next";

export async function listen(t, server) {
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

export async function startEmailCodeSite(t, auth, { appUrl, publishableKey = "fixture-publishable" } = {}) {
  // Pin the fixture's six-digit default independently of the developer's shell.
  const inheritedLength = process.env.PENPAL_EMAIL_CODE_LENGTH;
  delete process.env.PENPAL_EMAIL_CODE_LENGTH;
  t.after(() => {
    if (inheritedLength === undefined) delete process.env.PENPAL_EMAIL_CODE_LENGTH;
    else process.env.PENPAL_EMAIL_CODE_LENGTH = inheritedLength;
  });
  process.env.NEXT_PUBLIC_SUPABASE_URL = await listen(t, auth);
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = publishableKey;
  process.env.NODE_ENV = "production";
  // Hydrated server actions fetch their redirect target on the listening
  // origin. Keep that request on this fixture's ephemeral loopback port.
  const server = createServer();
  const origin = await listen(t, server);
  const app = next({ dev: false, hostname: "127.0.0.1", port: server.address().port });
  t.after(() => app.close());
  process.env.APP_URL = appUrl ?? origin;
  await app.prepare();
  // Next may also have loaded a local .env file during preparation.
  delete process.env.PENPAL_EMAIL_CODE_LENGTH;
  server.on("request", app.getRequestHandler());

  const newClient = () => createSiteClient(origin);
  return { ...newClient(), newClient };
}

function createSiteClient(origin) {
  const cookies = new Map();
  async function request(path, body, method = body ? "POST" : "GET", requestHeaders) {
    const headers = new Headers(requestHeaders);
    headers.set("cookie", [...cookies].map(([key, value]) => key + "=" + value).join("; "));
    if (body) headers.set("origin", origin);
    if (body && !(body instanceof FormData) && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(body);
    }
    const response = await fetch(origin + path, {
      method, body, headers, redirect: "manual",
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      const delimiter = pair.indexOf("=");
      cookies.set(pair.slice(0, delimiter), pair.slice(delimiter + 1));
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, location: response.headers.get("location"), headers: response.headers, html: bytes.toString("utf8"), bytes };
  }

  async function submit(page, fields, { path = "/login", field = "email", button } = {}) {
    const formHtml = [...page.html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)]
      .find(([html]) => button ? html.includes(`>${button}</button>`) : html.includes(`name="${field}"`))?.[0];
    assert.ok(formHtml, "Page has a form for " + path);
    const form = new FormData();
    for (const [input] of formHtml.matchAll(/<input\b[^>]*>/g)) {
      const name = input.match(/\bname="([^"]+)"/)?.[1];
      if (name?.startsWith("$ACTION_")) {
        form.append(name, unescapeAttribute(input.match(/\bvalue="([^"]*)"/)?.[1] ?? ""));
      }
    }
    assert.ok([...form.keys()].some((key) => /^\$ACTION_(REF|ID)_/.test(key)), "Form has a server action");
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    return request(path, form);
  }

  async function signOut() {
    const workspace = await request("/app");
    assert.equal(workspace.status, 200);
    const result = await submit(workspace, {}, { path: "/app", button: "Sign out" });
    assert.equal(result.status, 303);
    assert.equal(result.location, "/login");
    // Keep the cookie jar intact. The app must end its own session.
    for (const path of ["/app", "/app/new"]) {
      const blocked = await request(path);
      assert.equal(blocked.status, 307);
      assert.equal(blocked.location, "/login");
    }
  }

  return { request, submit, signOut, clearSession: () => cookies.clear() };
}
