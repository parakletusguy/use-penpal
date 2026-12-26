import assert from "node:assert/strict";
import test from "node:test";
import { confirmedRefund } from "../lib/paystack-refund.ts";

const merchant = "801";
const reference = "penpal-Test_927.a=1";
const event = { status: "processed", integration: 801, domain: "test", currency: "NGN",
  transaction_reference: reference, refund_reference: null, amount: "600" };
const payment = { id: 4_294_967_299, status: "reversed", reference, amount: 1000, currency: "NGN", domain: "test" };
const first = { id: 10, transaction: payment.id, integration: 801, amount: 400, currency: "NGN",
  status: "processed", domain: "test", reference: "REFUND-001", refunded_at: "2026-03-01T18:10:00.000Z" };
const last = { ...first, id: 11, reference: "REFUND-002", amount: 600, refunded_at: null,
  updated_at: "2026-03-02T10:15:30+01:00" };
const expected = { reference, transactionId: payment.id, amountMinor: 1000, currency: "NGN",
  occurredAt: "2026-03-02T09:15:30.000Z" };
const verifyPath = "/transaction/verify/penpal-Test_927.a%3D1";
const pagePath = "/refund?transaction=4294967299&currency=NGN&perPage=50&page=";
const reply = (data: unknown) => ({ status: true, data });
const verified = reply(payment);
function fixture(...responses: unknown[]) {
  const calls: string[] = [];
  const get = async (path: string) => {
    calls.push(path);
    return responses.shift();
  };
  return { get, calls };
}
const retry = { message: "Refund confirmation is incomplete. Retry later." };

test("read-only refund reconciliation uses the latest processed time and cumulative amount across pages", async () => {
  const page = (n: number, rows: unknown[]) => ({ ...reply(rows), meta: {
    page: n, pageCount: 2, perPage: 3, total: 6, skipped: (n - 1) * 3,
  } });
  const others = ["pending", "processing", "needs-attention", "failed"].map((status, index) =>
    ({ ...first, reference: null, id: 20 + index, status }));
  const pages = [page(1, [last, others[0], others[1]]), page(2, [others[2], first, others[3]])];
  for (const data of [event, { ...event, refund_reference: "refund-002", id: 11, transaction: payment.id },
    { ...event, amount: 400, refund_reference: "refund-001" }]) {
    const { get, calls } = fixture(verified, ...pages);
    assert.deepEqual(await confirmedRefund(data, merchant, get), expected);
    assert.deepEqual(calls, [verifyPath, pagePath + "1", pagePath + "2"]);
  }
});

test("equal partial amounts on distinct refunds count once each and use verified details when needed", async () => {
  const item = { ...last, amount: 400, updated_at: undefined, createdAt: first.refunded_at };
  const details = { ...item, updatedAt: last.updated_at };
  const { get, calls } = fixture(reply({ ...payment, status: "success" }), reply([first, item]), reply(details));
  assert.deepEqual(await confirmedRefund({ ...event, amount: "400" }, merchant, get),
    { ...expected, amountMinor: 800 });
  assert.deepEqual(calls, [verifyPath, pagePath + "1", "/refund/11"]);
  for (const change of [{ transaction: 9 }, { domain: "live" }, { amount: 25 }, { integration: 9 },
    { id: 9 }, { currency: "USD" }, { reference: "REFUND-003" }]) {
    const changed = fixture(verified, reply([item]), reply({ ...details, ...change }));
    assert.equal(await confirmedRefund({ ...event, amount: "400" }, merchant, changed.get), null);
  }
});

test("reject untrusted webhook fields before any reads, and reject mixed scopes or excess refunds", async () => {
  const empty = fixture();
  for (const change of [{ status: "pending" }, { integration: 802 }, { integration: "0801" }, { domain: "live" },
    { currency: "NGN&" }, { transaction_reference: "../other" }, { transaction_reference: ".." },
    { transaction_reference: "a?x=1" }, { amount: 0 }, { amount: "1e2" }, { amount: "600.00" },
    { amount: 2_147_483_648 }, { id: 2 ** 53 }, { transaction: "9007199254740993" }]) {
    assert.equal(await confirmedRefund({ ...event, ...change }, merchant, empty.get), null);
  }
  assert.deepEqual(empty.calls, []);
  for (const change of [{ domain: "live" }, { integration: 44 }, { amount: 500 }, { currency: "USD" },
    { reference: "other" }]) {
    const stub = fixture(reply({ ...payment, ...change }));
    assert.equal(await confirmedRefund(event, merchant, stub.get), null);
    assert.deepEqual(stub.calls, [verifyPath]);
  }
  assert.equal(await confirmedRefund({ ...event, transaction_id: 11 }, merchant, fixture(verified).get), null);
  for (const change of [{ domain: "live" }, { integration: 44 }, { currency: "USD" }, { transaction: 21 },
    { amount: 401 }, { reference: "refund-002" }]) {
    const stub = fixture(verified, reply([last, { ...first, ...change }]));
    assert.equal(await confirmedRefund(event, merchant, stub.get), null);
  }
});

test("missing, lagging or inconsistent provider data remains retryable with sanitized errors", async () => {
  const { get } = fixture(verified, reply([last]));
  await assert.rejects(confirmedRefund({ ...event, refund_reference: "refund-003" }, merchant, get), retry);
  await assert.rejects(confirmedRefund(event, merchant, async () => { throw Error("sensitive details"); }), retry);
  for (const replies of [[null], [{ status: false }], [reply({ ...payment, id: 2 ** 53 })],
    [verified, { status: false, data: [last] }], [verified, reply([])], [verified, reply([first])],
    [verified, reply([{ ...last, status: "processing" }])], [verified, reply([{ ...last, updated_at: "not-a-date" }])],
    [verified, reply([{ ...last, updated_at: null }])], [verified, reply([{ ...last, amount: "600.1" }])]]) {
    await assert.rejects(confirmedRefund(event, merchant, fixture(...replies).get), retry);
  }
});

test("incomplete or overlapping pages never publish a partial or duplicated total", async () => {
  const data = { ...event, amount: "400" };
  const start = { ...reply([first]), meta: { page: 1, perPage: 1, pageCount: 2, total: 2 } };
  const end = { ...reply([last]), meta: { ...start.meta, page: 2 } };
  for (const bad of [undefined, start, reply([last]), { ...end, data: [first] }, { ...end, data: [] },
    { ...end, meta: { ...end.meta, skipped: 0 } }, { ...end, meta: { ...end.meta, total: 3, pageCount: 3 } }]) {
    await assert.rejects(confirmedRefund(data, merchant, fixture(verified, start, bad).get), retry);
  }
  const excessive = { ...start, meta: { ...start.meta, pageCount: 11, total: 11 } };
  const { get, calls } = fixture(verified, excessive);
  await assert.rejects(confirmedRefund(data, merchant, get), retry);
  assert.equal(calls.length, 2);
});
