import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { recoverDatasetImport } from "../lib/dataset-recovery.ts";
import type { DatasetSummary } from "../lib/dataset.ts";

const bytes = "a,b\n1,2\n";
const file = new File([bytes], "scores.CSV");
const timeout = new DOMException("signal timed out", "TimeoutError");
const saved: DatasetSummary = {
  id: "saved", format: "csv", file_name: "other.csv", sheet_name: null, size_bytes: file.size,
  sha256: createHash("sha256").update(bytes).digest("hex"), row_count: 1, column_count: 2,
  parser_version: 1, created_at: "2026-12-18",
};

test("a lost import response reads the saved list once and matches bytes rather than a filename", async () => {
  let reads = 0;
  const result = await recoverDatasetImport(timeout, file, undefined, async () => {
    reads++;
    return [{ ...saved, file_name: file.name, sha256: "1".repeat(64) }, saved];
  });
  assert.deepEqual(result, { dataset: saved, recovered: true });
  assert.equal(reads, 1);
});

test("a workbook requires its selected worksheet even when saved bytes match", async () => {
  const workbook = new File([bytes], "scores.xlsx");
  const row = { ...saved, format: "xlsx" as const, sheet_name: "Students" };
  const lost = new TypeError("Failed to fetch");
  let reads = 0;
  const list = async () => { reads++; return [row]; };
  await assert.rejects(recoverDatasetImport(lost, workbook, undefined, list), /Check Saved datasets/);
  assert.equal(reads, 0);
  await assert.rejects(recoverDatasetImport(lost, workbook, "Teachers", list), /Check Saved datasets/);
  assert.equal((await recoverDatasetImport(lost, workbook, "Students", list)).dataset, row);
});

test("a truncated 201 import confirmation checks saved bytes once and never assumes a match", async () => {
  const fault = Object.assign(new Error("Unreadable response"), { status: 201 });
  let reads = 0;
  const result = await recoverDatasetImport(fault, file, undefined, async () => {
    reads++;
    return [saved];
  });
  assert.equal(reads, 1);
  assert.deepEqual(result, { dataset: saved, recovered: true });
  await assert.rejects(recoverDatasetImport(fault, file, undefined, async () => [
    { ...saved, file_name: file.name, sha256: "0".repeat(64) },
  ]), /Check Saved datasets/);
});

test("worksheet prompts and explicit failures never trigger recovery or lose their messages", async () => {
  for (const status of [200, 401, 404, 422, 503]) {
    const fault = Object.assign(new Error("Server response"), { status });
    let reads = 0;
    await assert.rejects(recoverDatasetImport(fault, file, undefined, async () => {
      reads++;
      return [saved];
    }), error => error === fault);
    assert.equal(reads, 0);
  }
});

test("an unavailable or unmatched saved list reports uncertainty without showing a raw timeout", async () => {
  for (const list of [async () => [], async () => [{ ...saved, size_bytes: 100 }],
    async () => { throw new TypeError("Failed to fetch"); }]) {
    await assert.rejects(recoverDatasetImport(timeout, file, undefined, list), /Check Saved datasets before trying again/);
  }
});
