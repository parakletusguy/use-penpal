import assert from "node:assert/strict";
import test from "node:test";
import { readReviewDecisions } from "../lib/review-decisions.ts";
import type { ReviewDecision } from "../lib/review-model.ts";

const key = (i: number) => i.toString(16).padStart(64, "0");
const row = (i: number): ReviewDecision => ({
  finding_key: key(i), state: "acknowledged", note: "Checked " + i, version: i + 1, updated_at: "2026-12-29T00:00:00Z",
});

test("review decisions survive short pages, sparse findings and repeated keys across batches", async () => {
  const keys = Array.from({ length: 45 }, (_, i) => key(i));
  const saved = [0, 3, 7, 32, 35, 36, 37, 44].map(row);
  const offsets: number[][] = [[], []];
  const decisions = await readReviewDecisions([...keys, keys[0]], async (batch, from, to) => {
    assert.ok(batch.length <= 36);
    offsets[batch[0] === keys[0] ? 0 : 1].push(from);
    const matches = saved.filter(item => batch.includes(item.finding_key));
    return { data: matches.slice(from, Math.min(to + 1, from + 2)), count: matches.length, error: null };
  });
  assert.deepEqual(offsets, [[0, 2, 4], [0, 2]]);
  assert.deepEqual(decisions, saved);
  assert.deepEqual(await readReviewDecisions([], () => assert.fail("no findings to read")), []);
  assert.deepEqual(await readReviewDecisions(keys, async () => ({ data: [], count: 0, error: null })), []);
});

test("an incomplete or changing review cannot masquerade as a full decision history", async () => {
  for (const next of [
    { data: [], count: 2 }, { data: [row(0)], count: 2 }, { data: [row(3)], count: 2 },
    { data: [row(1)], count: null }, { data: [row(1)], count: 3 },
    { data: null, count: null, error: new Error("unavailable") },
  ]) {
    await assert.rejects(readReviewDecisions([key(0), key(1)], async (_, from) => from
      ? { error: null, ...next } : { data: [row(0)], count: 2, error: null }));
  }
});
