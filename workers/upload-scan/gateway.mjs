import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const maxUploadBytes = 3 * 1024 * 1024;
const streamChunkBytes = 64 * 1024;
const maxReplyBytes = 1024;
const timeoutMs = 8_000;

function scanWithClamd(bytes, socketPath) {
  return new Promise((resolveVerdict, reject) => {
    const socket = createConnection(socketPath);
    let reply = Buffer.alloc(0);
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("Scan timed out.")));
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("Scan ended without a verdict.")));
    socket.once("connect", () => {
      socket.write("zINSTREAM\0");
      for (let start = 0; start < bytes.length; start += streamChunkBytes) {
        const chunk = bytes.subarray(start, start + streamChunkBytes);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
    socket.on("data", (chunk) => {
      if (reply.length + chunk.length > maxReplyBytes) {
        socket.destroy(new Error("Invalid scan response."));
        return;
      }
      reply = Buffer.concat([reply, chunk]);
      const end = reply.indexOf(0);
      if (end < 0) return;
      const line = reply.subarray(0, end).toString("utf8");
      if (line === "stream: OK") resolveVerdict("clean");
      else if (/^stream: [^\r\n]+ FOUND$/.test(line)) resolveVerdict("blocked");
      else reject(new Error("Scanner could not complete the scan."));
      socket.destroy();
    });
  });
}

function respond(response, status, hash) {
  if (response.destroyed) return;
  response.writeHead(status, {
    "Cache-Control": "private, no-store", "Connection": "close",
    ...(hash && { "X-PenPal-Upload-SHA256": hash }),
  });
  response.end();
}

export function createUploadScanner({ token, socketPath }) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token ?? "") || !socketPath) {
    throw new Error("Configure a scanner token and a local clamd socket.");
  }
  const expected = Buffer.from(`Bearer ${token}`);
  let active = 0;
  const server = createServer({ headersTimeout: timeoutMs, requestTimeout: timeoutMs }, async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/scan") return respond(response, 404);
    const supplied = Buffer.from(request.headers.authorization ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return respond(response, 401);
    if (request.headers["content-type"] !== "application/octet-stream" || request.headers["transfer-encoding"]) {
      return respond(response, 415);
    }
    const contentLength = request.headers["content-length"];
    if (!/^\d{1,7}$/.test(contentLength ?? "")) return respond(response, 400);
    const declared = Number(contentLength);
    if (declared < 1 || declared > maxUploadBytes) return respond(response, 413);
    if (active >= 4) return respond(response, 503);
    active++;
    try {
      let received = 0;
      const chunks = [];
      for await (const chunk of request) {
        received += chunk.length;
        if (received > declared) return respond(response, 400);
        chunks.push(chunk);
      }
      if (received !== declared) return respond(response, 400);
      const bytes = Buffer.concat(chunks, received);
      const verdict = await scanWithClamd(bytes, socketPath);
      const hash = createHash("sha256").update(bytes).digest("hex");
      respond(response, verdict === "clean" ? 204 : 422, hash);
    } catch {
      respond(response, 503);
    } finally {
      active--;
    }
  });
  server.setTimeout(timeoutMs, (socket) => socket.destroy());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const host = process.env.PENPAL_UPLOAD_SCANNER_HOST ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "0.0.0.0") throw new Error("Configure a valid scanner listen address.");
  createUploadScanner({ token: process.env.PENPAL_UPLOAD_SCANNER_TOKEN, socketPath: process.env.PENPAL_CLAMD_SOCKET })
    .listen(Number(process.env.PENPAL_UPLOAD_SCANNER_PORT ?? "8091"), host);
}
