import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const maxAnalysisResponse = 6 * 1024 * 1024;
const tokenPattern = /^[A-Za-z0-9_-]{32,128}$/;
const sha256Pattern = /^[a-f0-9]{64}$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const binaryType = "application/octet-stream";

// The encrypted ZIP contains only fixture.txt with the text "Synthetic PenPal scan fixture."
// Its test passphrase is penpal-fixture.
const encryptedUpload = Buffer.from(
  "UEsDBBQACQAAAF1ukF0AAAAAKgAAAB4AAAALACAAZml4dHVyZS50eHRVVA0ABzOJImsziSJrM4kia3V4CwAB" +
  "BAAAAAAEAAAAAJQO7k88l06rlA0vtNffYE+Z768f3vK4U1ZzH53KAQ7lZKnghqdF83BrYlBLBwiXPO+BKgAA" +
  "AB4AAABQSwECFAMUAAkAAABdbpBdlzzvgSoAAAAeAAAACwAgAAAAAAAAAAAAtoEAAAAAZml4dHVyZS50eHRV" +
  "VA0ABzOJImsziSJrM4kia3V4CwABBAAAAAAEAAAAAFBLBQYAAAAAAQABAFkAAACDAAAAAAA=",
  "base64",
);

function config(prefix, path, label) {
  const url = URL.parse(process.env[prefix + "_URL"] ?? "");
  const token = process.env[prefix + "_TOKEN"];
  if (!url || url.protocol !== "https:" || url.pathname !== path ||
      url.username || url.password || url.search || url.hash || !tokenPattern.test(token ?? "")) {
    throw new Error(label + " requires its HTTPS endpoint and a valid token.");
  }
  return { url, token, label };
}

async function post(service, body, contentType, timeout, expectedStatus, authenticated) {
  const headers = { "Content-Type": contentType };
  if (authenticated) headers.Authorization = "Bearer " + service.token;
  let response;
  try {
    response = await fetch(service.url, {
      method: "POST", headers, body, redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new Error(service.label + " could not complete its HTTPS request.");
  }
  if (response.status !== expectedStatus) {
    await response.body?.cancel();
    throw new Error(service.label + " returned HTTP " + response.status + " when HTTP " + expectedStatus + " was expected.");
  }
  if (expectedStatus !== 200) await response.body?.cancel();
  return response;
}

async function readAnalysis(response) {
  // The broker always declares the size of its JSON response.
  const length = Number(response.headers.get("content-length"));
  if (!Number.isInteger(length) || length < 1 || length > maxAnalysisResponse) {
    await response.body?.cancel();
    throw new Error("Analysis worker returned an invalid response size.");
  }
  try {
    return await response.json();
  } catch {
    throw new Error("Analysis worker did not return readable JSON.");
  }
}

async function verifyScanner(service) {
  const cleanUpload = Buffer.from("PenPal synthetic clean upload check.\n", "utf8");
  await post(service, cleanUpload, binaryType, 12_000, 401, false);
  for (const [body, status] of [[cleanUpload, 204], [encryptedUpload, 422]]) {
    const response = await post(service, body, binaryType, 12_000, status, true);
    if (response.headers.get("x-penpal-upload-sha256") !== hash(body)) {
      throw new Error("Upload scanner returned a digest that does not match the fixture for HTTP " + status + ".");
    }
  }
}

async function verifyAnalysis(service, runnerHash) {
  const job = {
    schemaVersion: 1,
    dataset: { id: "7ac1c30d-7928-4ef0-9c1f-905bda5b0b19", revision: 2, sha256: "a".repeat(64), parserVersion: 1 },
    parameters: { procedure: "descriptive", variables: [1] },
    columns: [{ id: 1, name: "Measurement", type: "number" }],
    rows: [[1], [2], [3]],
  };
  const body = Buffer.from(JSON.stringify(job), "utf8");
  await post(service, body, "application/json", 33_000, 401, false);
  const { manifest, result } = (await readAnalysis(
    await post(service, body, "application/json", 33_000, 200, true),
  )) ?? {};
  if (manifest?.runnerSha256 !== runnerHash || manifest.inputSha256 !== hash(body) ||
      !isDeepStrictEqual(manifest.dataset, job.dataset) || !isDeepStrictEqual(manifest.columns, job.columns) ||
      !isDeepStrictEqual(manifest.parameters, job.parameters)) {
    throw new Error("Analysis worker manifest does not match the expected runner or submitted job.");
  }
  if (result?.procedure !== "descriptive" || result.blocker || result.counts?.usedRows !== 3 ||
      result.counts.totalRows !== 3 || result.metrics?.mean !== 2) {
    throw new Error("Analysis worker did not return the expected descriptive result.");
  }
}

async function main() {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Error("TLS certificate validation must be enabled.");
  const scanner = config("PENPAL_UPLOAD_SCANNER", "/v1/scan", "Upload scanner");
  const analysis = config("PENPAL_ANALYSIS_WORKER", "/v1/run", "Analysis worker");
  const runnerHash = process.env.PENPAL_ANALYSIS_RUNNER_SHA256;
  if (!sha256Pattern.test(runnerHash ?? "")) throw new Error("Configure the expected analysis runner SHA-256.");
  await verifyScanner(scanner);
  console.log("Upload scanner verified over HTTPS. Clean text accepted, encrypted ZIP blocked, both digests matched.");
  await verifyAnalysis(analysis, runnerHash);
  console.log("Analysis worker verified over HTTPS with matching manifest and mean 2 from 3 rows.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Worker verification failed.");
  process.exitCode = 1;
});
