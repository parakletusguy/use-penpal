import assert from "node:assert/strict";
import test from "node:test";
import {
  confirmAccountDeletion, readAccountReceipt, retryAccountDeletion, sendDeletionCode, EmailCodesUnavailable, UnconfirmedCodeDelivery,
} from "../lib/account-deletion-client.ts";

const expectedOwnerId = "2e1a73a8-eb93-47f1-81f9-ff7ca376ef19";
const receipt = "abcd".repeat(16);
const input = { expectedOwnerId, receipt, code: "001234", confirmation: "DELETE" };
const pending = { state: "requested", requestedAt: "2026-12-22T18:45:00.123456+00:00", completedAt: null };
const completed = { ...pending, state: "completed", completedAt: "2026-12-22T19:45:01+01:00" };
const accepted = () => Response.json({ status: "requested" }, { status: 202 });
const read = { action: "read", receipt };
const confirm = { action: "confirm", ...input };

function responses(...steps: (() => Response)[]) {
  const calls: { endpoint: string; init?: RequestInit }[] = [];
  const send: typeof fetch = async (url, init) => {
    calls.push({ endpoint: String(url), init });
    return steps.shift()!();
  };
  function verify(...actions: object[]) {
    assert.deepEqual(calls.map(call => JSON.parse(String(call.init?.body))), actions);
    for (const { endpoint, init } of calls) {
      assert.equal(endpoint, "/api/account/deletion");
      assert.equal(init?.method, "POST");
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      assert.equal(new Headers(init.headers).get("Content-Type"), "application/json");
      assert.ok(init.signal instanceof AbortSignal);
    }
  }
  return { send, verify };
}

test("deletion sends an owner-bound code request and confirmation only once", async () => {
  const client = responses(() => Response.json({ status: "sent", codeLength: 6 }), accepted);
  assert.equal(await sendDeletionCode(expectedOwnerId, client.send), 6);
  await confirmAccountDeletion(input, client.send);
  client.verify({ action: "send-code", expectedOwnerId }, confirm);
  for (const reply of [accepted, () => new Response("{"), () => Response.json({ status: "sent" }, { status: 202 })]) {
    const invalid = responses(reply);
    await assert.rejects(sendDeletionCode(expectedOwnerId, invalid.send), /delivery/);
    invalid.verify({ action: "send-code", expectedOwnerId });
  }
});

test("deletion code entry follows the server on resend and distinguishes disabled codes from timeouts", async () => {
  const disabled = "Email codes are temporarily unavailable. Please try again later.";
  const client = responses(
    () => Response.json({ status: "sent", codeLength: 8 }),
    () => Response.json({ status: "sent", codeLength: 6 }),
    () => Response.json({ error: disabled }, { status: 503 }),
    () => Response.json({ status: "sent", codeLength: 7 }),
  );
  assert.equal(await sendDeletionCode(expectedOwnerId, client.send), 8);
  assert.equal(await sendDeletionCode(expectedOwnerId, client.send), 6);
  await assert.rejects(sendDeletionCode(expectedOwnerId, client.send),
    error => error instanceof EmailCodesUnavailable && error.message === disabled);
  await assert.rejects(sendDeletionCode(expectedOwnerId, client.send), UnconfirmedCodeDelivery);
  client.verify(...Array(4).fill({ action: "send-code", expectedOwnerId }));
  const refused = responses(() => Response.json({ error: disabled }, { status: 503 }));
  await assert.rejects(confirmAccountDeletion(input, refused.send), EmailCodesUnavailable);
  refused.verify(confirm);
});

test("eight-digit deletion confirmation keeps leading zeroes and rejects six digits locally", async () => {
  const client = responses(accepted);
  for (const code of [input.code, "0123456", "001234567", "0012 345", "0012345x"]) {
    await assert.rejects(confirmAccountDeletion({ ...input, code }, client.send, 8), /verification code/);
  }
  const code = "00123456";
  await confirmAccountDeletion({ ...input, code }, client.send, 8);
  client.verify({ ...confirm, code });
});

test("invalid account, confirmation or token is rejected locally", async () => {
  const client = responses();
  await assert.rejects(sendDeletionCode("wrong", client.send));
  for (const invalid of [{ code: "123" }, { confirmation: "delete" }, { expectedOwnerId: "" }, { receipt: "A".repeat(64) }]) {
    await assert.rejects(confirmAccountDeletion({ ...input, ...invalid }, client.send));
  }
  await assert.rejects(readAccountReceipt("", undefined, client.send));
  await assert.rejects(retryAccountDeletion(receipt.slice(1), client.send));
  client.verify();
});

test("a changed account or rejected confirmation cannot borrow an old receipt", async () => {
  const changed = () => Response.json({ error: "The signed-in account changed. Reload Data and privacy before continuing." }, { status: 409 });
  const client = responses(changed, changed);
  await assert.rejects(sendDeletionCode(expectedOwnerId, client.send), /account changed/);
  await assert.rejects(confirmAccountDeletion(input, client.send), /account changed/);
  client.verify({ action: "send-code", expectedOwnerId }, confirm);
  for (const status of [400, 401, 403, 409, 429]) {
    const rejected = responses(() => Response.json({ status: "requested" }, { status }), () => Response.json({ receipt: completed }));
    await assert.rejects(confirmAccountDeletion(input, rejected.send));
    rejected.verify(confirm);
  }
});

test("an ambiguous confirmation reads the same receipt once without resending the code", async () => {
  for (const failure of [
    () => { throw new TypeError("offline"); },
    () => new Response('{"status":', { status: 202 }),
    () => Response.json({ status: "sent" }, { status: 202 }),
    () => Response.json({ status: "requested" }),
    () => new Response(null, { status: 503 }),
  ]) {
    const client = responses(failure, () => Response.json({ receipt: pending }));
    await confirmAccountDeletion(input, client.send);
    client.verify(confirm, read);
  }
  for (const failure of [() => new Response(null, { status: 404 }), () => Response.json({ receipt: {} }), () => new Response("{")]) {
    const client = responses(() => new Response(""), failure);
    await assert.rejects(confirmAccountDeletion(input, client.send), /private receipt/);
    client.verify(confirm, read);
  }
});

test("reads and retries preserve the returned state and reject inconsistent times or statuses", async () => {
  for (const row of [pending, completed, { ...pending, state: "processing" }, { ...pending, state: "interrupted" }]) {
    const response = () => Response.json({ receipt: row });
    const client = responses(response, response);
    assert.deepEqual(await readAccountReceipt(receipt, undefined, client.send), row);
    assert.deepEqual(await retryAccountDeletion(receipt, client.send), row);
    client.verify(read, { action: "retry", receipt });
  }
  for (const row of [null, { ...pending, state: "deleted" }, { ...pending, requestedAt: "invalid" },
    { ...pending, state: "completed" }, { ...completed, state: "requested" }, { ...completed, completedAt: "invalid" },
    { ...completed, completedAt: "2026-12-22T19:45:00+01:00" }]) {
    const client = responses(() => Response.json({ receipt: row }), () => Response.json({ receipt: row }));
    await assert.rejects(readAccountReceipt(receipt, undefined, client.send), /unavailable/);
    await assert.rejects(retryAccountDeletion(receipt, client.send), /retry/);
    client.verify(read, { action: "retry", receipt });
  }
  const client = responses(() => Response.json({ receipt: completed }, { status: 202 }));
  await assert.rejects(retryAccountDeletion(receipt, client.send), /retry/);
  client.verify({ action: "retry", receipt });
});

test("a confirmation timeout uses a separate deadline for recovery and reads honour cancellation", async t => {
  const timedOut = AbortSignal.abort(new DOMException("Expired", "TimeoutError"));
  const deadlines = [timedOut, new AbortController().signal, new AbortController().signal];
  const delays: number[] = [];
  t.mock.method(AbortSignal, "timeout", (delay: number) => {
    delays.push(delay);
    return deadlines.shift()!;
  });
  const actions: string[] = [];
  const controller = new AbortController();
  const send: typeof fetch = async (_, init) => {
    actions.push(JSON.parse(String(init?.body)).action);
    if (actions.length === 3) controller.abort();
    init?.signal?.throwIfAborted();
    return Response.json({ receipt: completed });
  };
  await confirmAccountDeletion(input, send);
  await assert.rejects(readAccountReceipt(receipt, controller.signal, send), { name: "AbortError" });
  assert.deepEqual(actions, ["confirm", "read", "read"]);
  assert.equal(delays.length, 3);
  assert.ok(delays.every(delay => delay > 0 && delay <= 60_000));
});
