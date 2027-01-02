import assert from "node:assert/strict";
import test from "node:test";
import { availableTokens, requestAllowance } from "../lib/etta-allowance.ts";
import { estimateStructuredRequest, requestStructuredEvidence } from "../lib/openai-structured.ts";

const day = { limit: 10_000, reported: 500, reserved: 2000, unconfirmed: 500 };
const month = { ...day, limit: 100_000 };
const account = { day, month, evidenceAttempts: 0 };

test("request allowance counts running and unconfirmed usage and checks both windows", () => {
  assert.equal(availableTokens(day), 7000);
  assert.equal(availableTokens({ ...day, reported: 20_000 }), 0);
  assert.deepEqual(requestAllowance(account, 7000), { day: 7000, month: 97000, attempts: 60, blocked: null, warning: "day" });
  assert.equal(requestAllowance(account, 7001).blocked, "day");
  assert.equal(requestAllowance({ ...account, month: { ...month, reported: 96_501 } }, 1000).blocked, "month");
  assert.equal(requestAllowance({ ...account, evidenceAttempts: 60 }, 1).blocked, "attempts");
  for (const invalid of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => requestAllowance(account, invalid));
});

test("warn on reaching 85 percent after the proposed request without blocking the final available start", () => {
  assert.equal(requestAllowance(account, 5499).warning, null);
  assert.equal(requestAllowance(account, 5500).warning, "day");
  assert.equal(requestAllowance({ ...account, month: { ...month, reported: 82_499 } }, 1).warning, "month");
  assert.equal(requestAllowance({ ...account, evidenceAttempts: 49 }, 1).warning, null);
  assert.equal(requestAllowance({ ...account, evidenceAttempts: 50 }, 1).warning, "attempts");
  assert.deepEqual(requestAllowance({ ...account, evidenceAttempts: 59 }, 1),
    { day: 7000, month: 97000, attempts: 1, warning: "attempts", blocked: null });
});

test("a writing preview matches the exact reservation for the serialized task without contacting a provider", async t => {
  const provider = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected provider call"); });
  const request = { skill: "writing-suggestion" as const, instructions: ["Review the selected text."], schema: {},
    input: { selection: "Méthodes et résultats", sourceTitles: ["Àjọṣepọ̀"], context: null, abstract: null } };
  const estimate = estimateStructuredRequest(request);
  const longer = estimateStructuredRequest({ ...request, input: { ...request.input, abstract: "Additional evidence." } });
  assert.ok(longer > estimate);
  let reservations = 0;
  await assert.rejects(requestStructuredEvidence("fixture", new AbortController().signal, request, async (_model, units) => {
    assert.equal(units, estimate);
    reservations++;
    throw new Error("Stopped at reservation");
  }), /Stopped at reservation/);
  assert.equal(reservations, 1);
  assert.equal(provider.mock.callCount(), 0);
});
