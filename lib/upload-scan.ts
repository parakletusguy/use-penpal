import "server-only";
import { observeServiceFailure } from "@/lib/service-monitor";
import { createHash } from "node:crypto";

const failures = {
  blocked: { error: "The file was blocked by PenPal’s safety scan. Choose another file.", status: 422 },
  unavailable: { error: "PenPal couldn’t complete the file safety scan. Try uploading again later.", status: 503 },
};

function scannerConfig() {
  const url = URL.parse(process.env.PENPAL_UPLOAD_SCANNER_URL ?? "");
  const token = process.env.PENPAL_UPLOAD_SCANNER_TOKEN;
  if (!url || url.username || url.password || url.search || url.hash || !token || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    return null;
  }
  const loopback = process.env.VERCEL !== "1" && url.protocol === "http:"
    && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return url.protocol === "https:" || loopback ? { url, token } : null;
}

export const uploadScannerConfigured = () => Boolean(scannerConfig());

export async function uploadScanFailure(bytes: Uint8Array, signal: AbortSignal) {
  const config = scannerConfig();
  if (!config) return failures.unavailable;
  const { url, token } = config;
  const unavailable = () => {
    if (!signal.aborted) observeServiceFailure("scanner");
    return failures.unavailable;
  };

  try {
    const hash = createHash("sha256").update(bytes).digest("hex");
    const response = await fetch(url, {
      method: "POST", cache: "no-store", redirect: "error",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
      body: Uint8Array.from(bytes), signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    });
    await response.body?.cancel();
    if (response.headers.get("x-penpal-upload-sha256") !== hash) return unavailable();
    if (response.status === 204) return null;
    return response.status === 422 ? failures.blocked : unavailable();
  } catch {
    return unavailable();
  }
}
