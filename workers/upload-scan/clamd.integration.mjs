import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { createUploadScanner } from "./gateway.mjs";

test("ClamAV allows a benign upload and rejects the test marker across stream chunks", { timeout: 25_000 }, async (t) => {
  const socketPath = process.env.PENPAL_TEST_CLAMD_SOCKET;
  const marker = process.env.PENPAL_TEST_SCAN_MARKER;
  assert.ok(socketPath && marker, "Start a fixture daemon using test-clamd.sh");

  const token = randomBytes(32).toString("base64url");
  const gateway = createUploadScanner({ token, socketPath }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise((done) => gateway.close(done)));

  const clean = Buffer.alloc(3 * 1024 * 1024, 0xa5);
  const marked = Buffer.from(clean);
  marked.write(marker, 64 * 1024 - 8, "ascii");
  const url = `http://127.0.0.1:${gateway.address().port}/v1/scan`;
  for (const [bytes, expected] of [[clean, 204], [marked, 422]]) {
    const response = await fetch(url, {
      method: "POST", body: bytes,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
    });
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("x-penpal-upload-sha256"), createHash("sha256").update(bytes).digest("hex"));
  }
});
