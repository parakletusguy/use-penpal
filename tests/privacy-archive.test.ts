import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { packageDataExport } from "../lib/data-export.ts";
import { preparePrivacyArchive, readPrivacyArchive } from "../lib/privacy-archive.ts";

const owner = { id: "67c28d92-4a82-4639-b600-50e0489674bf", email: "author@example.test" };
const project = "af67ad17-e22b-4d8a-83ff-b0b8fc345a5c";
const other = "cdacf199-e93d-450e-8e65-b834d9e18e29";
const signal = new AbortController().signal;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function fixture(projectId: string | null) {
  const bytes = new Uint8Array(packageDataExport({ status: "ready", files: [], data: {
    schemaVersion: 1, exportedAt: "2026-12-29T12:00:00Z", scope: projectId ? "project" : "account",
    account: projectId ? null : { id: owner.id },
    projects: [{ project: { id: project, owner_id: owner.id }, datasets: [], manuscriptImports: [],
      notes: [{ project_id: project, owner_id: owner.id, body: "Àjọṣepọ̀" }], ...(projectId ? { claimReassessments: [] } : {}) }],
  } }, owner, projectId));
  const name = projectId ? "penpal-project-" + projectId + ".zip" : "penpal-account-data.zip";
  const headers = new Headers({
    "Content-Type": "application/zip",
    "Content-Disposition": 'attachment; filename="' + name + '"',
    "X-PenPal-Archive-SHA256": sha256(bytes),
    "X-PenPal-Reassessment-History": projectId ? "included" : "unavailable",
  });
  return { bytes, headers, name };
}

test("account and project downloads verify the actual ZIP bytes and retain the history warning", async () => {
  for (const target of [null, project]) {
    const { bytes, headers, name } = fixture(target);
    const result = await preparePrivacyArchive(target, signal, async (url, init) => {
      assert.equal(url, "/api/account/data-export" + (target ? "?project=" + target : ""));
      assert.equal(init?.signal?.aborted, false);
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.redirect, "error");
      return new Response(bytes, { headers });
    });
    assert.equal(result.name, name);
    assert.equal(result.historyIncluded, !!target);
    assert.equal(result.archive.type, "application/zip");
    assert.deepEqual(new Uint8Array(await result.archive.arrayBuffer()), bytes);
  }
});

test("a truncated, changed, partial or incorrectly scoped transfer never becomes a download", async () => {
  const { bytes, headers } = fixture(project);
  const changed = bytes.slice();
  changed[30] ^= 1;
  for (const body of [bytes.slice(0, -1), changed, new Uint8Array()]) {
    await assert.rejects(readPrivacyArchive(new Response(body, { headers }), project, signal), /verify the ZIP/);
  }
  for (const target of [other, null]) {
    await assert.rejects(readPrivacyArchive(new Response(bytes, { headers }), target, signal), /verify the ZIP/);
  }
  await assert.rejects(readPrivacyArchive(new Response(bytes, { headers, status: 206 }), project, signal), /verify the ZIP/);
  const partial = new Headers(headers);
  partial.set("Content-Range", "bytes 0-20/22");
  await assert.rejects(readPrivacyArchive(new Response(bytes, { headers: partial }), project, signal), /verify the ZIP/);
  for (const key of ["Content-Type", "Content-Disposition", "X-PenPal-Archive-SHA256"]) {
    const missing = new Headers(headers);
    missing.delete(key);
    await assert.rejects(readPrivacyArchive(new Response(bytes, { headers: missing }), project, signal), /verify the ZIP/);
  }
  headers.set("X-PenPal-Archive-SHA256", sha256(new Uint8Array()));
  await assert.rejects(readPrivacyArchive(new Response(null, { headers }), project, signal), /verify the ZIP/);
});

test("an interrupted or cancelled ZIP stays unavailable and a fresh request can recover", async () => {
  const { bytes, headers } = fixture(null);
  const broken = new ReadableStream({ start(controller) { controller.error(new TypeError("stream failed")); } });
  await assert.rejects(readPrivacyArchive(new Response(broken, { headers }), null, signal), /connection/);
  const controller = new AbortController();
  const delayed = new ReadableStream({ start(stream) { stream.enqueue(bytes); stream.close(); } });
  const pending = readPrivacyArchive(new Response(delayed, { headers }), null, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(preparePrivacyArchive(null, signal, async () => { throw new TypeError("offline"); }), /connection/);
  await assert.rejects(preparePrivacyArchive(null, signal, async () => new Response("not JSON", { status: 503 })), /Try again/);
  await assert.rejects(preparePrivacyArchive(null, signal, async () =>
    Response.json({ error: "Try exporting individual projects." }, { status: 413 })), /individual projects/);
  const recovered = await preparePrivacyArchive(null, signal, async () => new Response(bytes, { headers }));
  assert.equal(recovered.archive.size, bytes.length);
});

test("a stalled ZIP times out during transfer, while changing scope still cancels immediately", async t => {
  const { bytes, headers } = fixture(project);
  for (const cancel of [false, true]) {
    const caller = new AbortController();
    const deadline = new AbortController();
    const timer = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    let interrupted = false;
    const result = preparePrivacyArchive(project, caller.signal, async (_, init) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, 4));
          init?.signal?.addEventListener("abort", () => {
            interrupted = true;
            controller.error(init.signal?.reason);
          }, { once: true });
          setImmediate(() => (cancel ? caller : deadline).abort());
        },
      });
      return new Response(stream, { headers });
    });
    await assert.rejects(result, cancel ? { name: "AbortError" } : /too long/);
    assert.ok(interrupted);
    assert.equal(caller.signal.aborted, cancel);
    timer.mock.restore();
  }
  const fresh = await preparePrivacyArchive(project, signal, async () => new Response(bytes, { headers }));
  assert.equal(fresh.archive.size, bytes.length);
});
