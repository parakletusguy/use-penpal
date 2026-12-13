import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createUploadScanner } from "./gateway.mjs";

test("the upload gateway accepts only authorized bytes and returns the ClamAV verdict or unavailability", { timeout: 25_000 }, async (t) => {
  const socketPath = process.env.PENPAL_TEST_CLAMD_SOCKET;
  const marker = process.env.PENPAL_TEST_SCAN_MARKER;
  let url = process.env.PENPAL_TEST_SCAN_URL;
  const token = url ? process.env.PENPAL_UPLOAD_SCANNER_TOKEN : randomBytes(32).toString("base64url");
  assert.ok(marker && token && (url || socketPath), "Start a fixture scanner using test-clamd.sh or test-compose.sh");

  if (!url) {
    const gateway = createUploadScanner({ token, socketPath }).listen(0, "127.0.0.1");
    await once(gateway, "listening");
    t.after(() => new Promise((done) => gateway.close(done)));
    url = `http://127.0.0.1:${gateway.address().port}/v1/scan`;
  }
  const unauthenticated = await fetch(url, { method: "POST" });
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.headers.get("x-penpal-upload-sha256"), null);

  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" };
  if (process.env.PENPAL_TEST_SCAN_UNAVAILABLE === "1") {
    const response = await fetch(url, { method: "POST", body: Buffer.from("Scanner outage fixture"), headers });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("x-penpal-upload-sha256"), null);
    return;
  }

  const clean = Buffer.alloc(3 * 1024 * 1024, 0xa5);
  const marked = Buffer.from(clean);
  marked.write(marker, 64 * 1024 - 8, "ascii");
  for (const [bytes, expected] of [[clean, 204], [marked, 422]]) {
    const response = await fetch(url, { method: "POST", body: bytes, headers });
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("x-penpal-upload-sha256"), createHash("sha256").update(bytes).digest("hex"));
  }
});
