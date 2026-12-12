import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createUploadScanner } from "./gateway.mjs";

test("the upload gateway sends only authorized uploads to clamd and requires a complete verdict", async (t) => {
  const pipeName = `penpal-scan-${randomUUID()}`;
  const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\${pipeName}` : join(tmpdir(), pipeName);
  const seen = [];
  const daemon = createServer((socket) => {
    let command = false;
    let buffer = Buffer.alloc(0);
    const chunks = [];
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!command) {
        const end = buffer.indexOf(0);
        if (end < 0) return;
        assert.equal(buffer.subarray(0, end).toString(), "zINSTREAM");
        command = true;
        buffer = buffer.subarray(end + 1);
      }
      while (buffer.length >= 4) {
        const size = buffer.readUInt32BE();
        if (size === 0) {
          const bytes = Buffer.concat(chunks);
          seen.push(bytes);
          if (bytes.toString() === "blocked example") socket.end("stream: Example.Signature FOUND\0");
          else if (bytes.toString() === "incomplete verdict") socket.end("stream: OK");
          else socket.end("stream: OK\0");
          return;
        }
        assert(size <= 64 * 1024);
        if (buffer.length < 4 + size) return;
        chunks.push(buffer.subarray(4, 4 + size));
        buffer = buffer.subarray(4 + size);
      }
    });
  }).listen(socketPath);
  await once(daemon, "listening");
  t.after(() => new Promise((done) => daemon.close(done)));

  const token = "local-test-token-for-the-upload-gateway";
  const gateway = createUploadScanner({ token, socketPath }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise((done) => gateway.close(done)));
  const url = `http://127.0.0.1:${gateway.address().port}/v1/scan`;
  const upload = (body, auth = token, format = "application/octet-stream") => fetch(url, {
    method: "POST", body, headers: { Authorization: `Bearer ${auth}`, "Content-Type": format },
  });
  assert.equal((await upload("unauthorized", "incorrect")).status, 401);
  assert.equal((await upload("wrong media type", token, "text/plain")).status, 415);
  assert.equal((await upload("")).status, 413);
  assert.equal(seen.length, 0);

  const publicSample = Buffer.alloc(128 * 1024 + 7, 42);
  const allowed = await upload(publicSample);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("x-penpal-upload-sha256"), createHash("sha256").update(publicSample).digest("hex"));
  assert.deepEqual(seen[0], publicSample);
  assert.equal((await upload("blocked example")).status, 422);
  const failed = await upload("incomplete verdict");
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("x-penpal-upload-sha256"), null);
  assert.equal(seen.length, 3);
});
