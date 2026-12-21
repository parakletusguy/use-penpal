import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { verifyPaystackSignature } from "../lib/paystack-signature.ts";

const now = 1760270400;
const secret = "whsec_local_test_only";
const payload = new TextEncoder().encode('{ "event": "charge.success", "data": {"amount":1.50, "text":"₦"} }\n');
function signedHex(key = secret, timestamp = String(now)) {
  const bytes = Buffer.concat([Buffer.from(timestamp + "."), payload]);
  return createHmac("sha512", key).update(bytes).digest("hex");
}
function headers(value: string) {
  return new Headers({ "Paystack-Signature": value });
}
const valid = "v1=whk_local:" + signedHex();
const signed = headers("t=" + now + "," + valid);

test("Paystack checks the exact raw bytes and complete webhook secret", () => {
  assert.ok(verifyPaystackSignature(payload, signed, secret, now));
  const normalized = Buffer.from(JSON.stringify(JSON.parse(Buffer.from(payload).toString())));
  assert.equal(verifyPaystackSignature(normalized, signed, secret, now), false);
  assert.equal(verifyPaystackSignature(payload.slice(0, -1), signed, secret, now), false);
  assert.equal(verifyPaystackSignature(payload, signed, "whsec_unrelated", now), false);
  const digest = signedHex(secret.slice("whsec_".length));
  assert.equal(verifyPaystackSignature(payload, headers("t=" + now + ",v1=whk_local:" + digest), secret, now), false);
  for (const key of ["", "whsec_", "whsec_invalid secret", "sk_test_invalid"]) {
    const header = headers("t=" + now + ",v1=whk_local:" + signedHex(key));
    assert.equal(verifyPaystackSignature(payload, header, key, now), false);
  }
});

test("Paystack accepts either signature during rotation and skips unsupported fields", () => {
  const old = "v1=whk_old:" + signedHex("whsec_previous_test");
  for (const pair of [[old, valid], [valid, old]]) {
    const header = headers("v2=ignored, " + pair[0] + ", t = " + now + ", v1=bad, " + pair[1]);
    assert.ok(verifyPaystackSignature(payload, header, secret, now));
    assert.ok(verifyPaystackSignature(payload, header, "whsec_previous_test", now));
    assert.equal(verifyPaystackSignature(payload, header, "whsec_unknown", now), false);
  }
});

test("Paystack enforces one signed timestamp and a symmetric five-minute tolerance", () => {
  for (const age of [-301, -300, 300, 301]) {
    assert.equal(verifyPaystackSignature(payload, signed, secret, now + age), Math.abs(age) <= 300);
  }
  for (const stamp of ["", "t=", "t=" + now + ",t=" + now, "t=+" + now, "t=" + now + ".0",
    "t=foo", "t=" + (now + 1), "t=" + Number.MAX_SAFE_INTEGER + "0"]) {
    assert.equal(verifyPaystackSignature(payload, headers(stamp + "," + valid), secret, now), false);
  }
  assert.equal(verifyPaystackSignature(payload, signed, secret, Number.NaN), false);
});

test("Paystack ignores the legacy header and rejects invalid v1 encodings without throwing", () => {
  const digest = signedHex();
  const legacy = new Headers({ "x-paystack-signature": createHmac("sha512", secret).update(payload).digest("hex") });
  assert.equal(verifyPaystackSignature(payload, legacy, secret, now), false);
  for (const entry of ["", "v1=" + digest, "v1=other:" + digest, "v1=whk_:" + digest,
    "v1=whk_local:" + digest.toUpperCase(), valid.slice(0, -1), valid + "0", valid + ":extra",
    "v1=whk_local:" + "z".repeat(128), "v2=whk_local:" + digest]) {
    const header = new Headers(legacy);
    header.set("Paystack-Signature", "t=" + now + "," + entry);
    assert.equal(verifyPaystackSignature(payload, header, secret, now), false);
  }
});
