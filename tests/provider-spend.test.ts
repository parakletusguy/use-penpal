import assert from "node:assert/strict";
import test from "node:test";
import { providerCharge, providerHold, providerPolicy } from "../lib/provider-spend.ts";
import { ettaPlans, type ModelTask } from "../lib/etta-policy.ts";

const config = { project: "synthetic-review", monthlyUsd: 2.5, alertUsd: [0.05, 2], tasks: ["claim-check"] };
const rate = { input: 0.25, output: 3.75, cachedInput: 0.05 };
const rates = JSON.stringify({ [ettaPlans["claim-check"].model]: rate });
const settings = JSON.stringify(config);
const policy = providerPolicy("claim-check", settings, rates)!;

test("an Etta key alone cannot authorize any provider task", () => {
  for (const task of Object.keys(ettaPlans) as ModelTask[]) {
    assert.equal(providerPolicy(task, undefined, rates), null);
    assert.equal(providerPolicy(task, settings, undefined), null);
    if (task !== "claim-check") assert.equal(providerPolicy(task, settings, rates), null);
  }
  for (const override of [{ project: "bad name" }, { project: "" }, { tasks: [] }, { tasks: ["claim-check", "claim-check"] },
    { tasks: ["claim-check", "unknown"] }, { alertUsd: [] }, { alertUsd: [0] }, { monthlyUsd: 0 },
    { alertUsd: [2, 1] }, { alertUsd: [1, 1] }, { alertUsd: [2.5] }, { monthlyUsd: 4.0000001 },
    { extra: "unused" }]) {
    assert.equal(providerPolicy("claim-check", JSON.stringify({ ...config, ...override }), rates), null);
  }
  for (const invalid of ["null", "bad", "{}", JSON.stringify({ other: rate }),
    ...[{ output: -1 }, { output: 0 }, { input: "2" }, { cachedInput: undefined }, { input: 0.0000001 }]
      .map(change => JSON.stringify({ [ettaPlans["claim-check"].model]: { ...rate, ...change } }))]) {
    assert.equal(providerPolicy("claim-check", settings, invalid), null);
  }
});

test("reserves at the highest exact-model rate and only reconciles consistent usage", () => {
  assert.equal(policy.limit, 2_500_000);
  assert.deepEqual(policy.alerts, [50_000, 2_000_000]);
  assert.equal(providerHold(policy, 3), 12);
  assert.equal(providerHold(policy, 2_000_000), 7_500_000);
  for (const units of [0, -1, 1.2, 2_000_001]) assert.throws(() => providerHold(policy, units));
  const usage = { outcome: "reported", units: 12 } as const;
  const details = { input_tokens: 10, output_tokens: 2, input_tokens_details: { cached_tokens: 4 } };
  assert.equal(providerCharge(policy, usage, details), 10);
  for (const invalid of [undefined, null, {}, { ...details, output_tokens: -1 }, { ...details, input_tokens: 9 },
    { ...details, input_tokens_details: {} }, { ...details, input_tokens_details: { cached_tokens: 11 } }]) {
    assert.equal(providerCharge(policy, usage, invalid), null);
  }
  assert.equal(providerCharge(policy, { outcome: "unconfirmed", units: null }, details), null);
  assert.equal(providerCharge(policy, { outcome: "rejected", units: 0 }, undefined), 0);
});

test("embeddings have a separate rate, task and token accounting", () => {
  const task = "evidence-search";
  const embedding = providerPolicy(task, JSON.stringify({ ...config, tasks: [task] }),
    JSON.stringify({ [ettaPlans[task].model]: { input: 0.02 } }))!;
  assert.equal(providerHold(embedding, 501), 11);
  const usage = { outcome: "reported", units: 50 } as const;
  assert.equal(providerCharge(embedding, usage, { prompt_tokens: 50 }), 1);
  assert.equal(providerCharge(embedding, usage, { input_tokens: 50 }), null);
});
