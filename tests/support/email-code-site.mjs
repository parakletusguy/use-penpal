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

export async function startEmailCodeSite(t, auth, appUrl) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = await listen(t, auth);
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "fixture-publishable";
  process.env.NODE_ENV = "production";
  const app = next({ dev: false });
  t.after(() => app.close());
  const origin = await listen(t, createServer(app.getRequestHandler()));
  process.env.APP_URL = appUrl ?? origin;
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

  return { request, submit, clearSession: () => cookies.clear() };
}
