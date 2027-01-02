import assert from "node:assert/strict";
import test from "node:test";
import { exportFailure, matchesExport, type ExportFormat } from "../lib/export-settings.ts";
import { docxContentType } from "../lib/manuscript-docx.ts";

test("download matches the requested format, displayed revision and readiness", () => {
  const types: Record<ExportFormat, string> = { docx: docxContentType, pdf: "application/pdf",
    readiness: "text/plain; charset=utf-8", warnings: "text/plain; charset=utf-8" };
  for (const format of Object.keys(types) as ExportFormat[]) {
    const response = new Response("synthetic", { headers: { "Content-Type": types[format],
      "X-PenPal-Revision": "8", "X-PenPal-Readiness": "draft" } });
    assert.ok(matchesExport(response, format, 7, false));
    assert.equal(matchesExport(response, format, 8, false), false);
    assert.equal(matchesExport(response, format, 7, true), false);
    response.headers.set("X-PenPal-Readiness", "verified-ready");
    assert.ok(matchesExport(response, format, 7, true));
    assert.equal(matchesExport(response, format, 7, false), false);
    response.headers.set("Content-Type", "text/html");
    assert.equal(matchesExport(response, format, 7, true), false);
  }
});

test("export timeouts explain recovery without obscuring server messages", () => {
  const timedOut = new DOMException("signal timed out", "TimeoutError");
  assert.match(exportFailure(timedOut, "preview", false), /preview took too long.*Refresh/);
  assert.match(exportFailure(new TypeError(), "download", true), /download took too long/);
  assert.match(exportFailure(new TypeError("Failed to fetch"), "preview", false), /connection/);
  assert.equal(exportFailure(new Error("Sign in again."), "preview", false), "Sign in again.");
});
