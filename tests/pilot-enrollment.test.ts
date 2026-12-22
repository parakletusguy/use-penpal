import assert from "node:assert/strict";
import test from "node:test";
import { prepareEnrollment } from "../scripts/pilot-enrollment.ts";

const owner = "dcf3afe4-5008-433f-86c6-7c40fb83875b";
const env = {
  PENPAL_PILOT_TEST_PROJECT_REF: "rftwytllryzfxpjihhmh",
  PENPAL_PILOT_TEST_SECRET_KEY: "sb_secret_" + "fixture".repeat(5),
  PENPAL_PILOT_TEST_OWNER_ID: owner, PENPAL_PILOT_TEST_COHORT: "trca-february",
  PENPAL_PILOT_TEST_OPENS_AT: "2098-01-01T00:00:00Z", PENPAL_PILOT_TEST_CLOSES_AT: "2098-03-01T00:00:00Z",
  PENPAL_PILOT_TEST_EMAIL: "approved@penpal.example.test",
};
const write = { ...env, PENPAL_PILOT_TEST_MODE: "insert" };
const user = { id: owner, email: env.PENPAL_PILOT_TEST_EMAIL, email_confirmed_at: "2025-12-18T00:00:00Z", is_anonymous: false };
const yes = async () => true;
function fixture(users: object[] = [user], enrolled: unknown = [], incomplete = false) {
  const writes: object[] = [];
  let reads = 0;
  const send: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    assert.equal(url.hostname, env.PENPAL_PILOT_TEST_PROJECT_REF + ".supabase.co");
    assert.equal(init?.redirect, "error");
    if (url.pathname === "/auth/v1/admin/users/" + owner) {
      assert.equal(init?.method, "GET");
      return Response.json(users[Math.min(reads++, users.length-1)]);
    }
    assert.equal(url.pathname, "/rest/v1/research_pilot_enrollments");
    if (init?.method === "GET") {
      assert.equal(url.searchParams.get("owner_id"), "eq." + owner);
      return Response.json(enrolled);
    }
    assert.equal(init?.method, "POST");
    assert.ok(!new Headers(init.headers).get("prefer")?.includes("resolution="));
    const row = JSON.parse(String(init.body));
    writes.push(row);
    return Response.json(incomplete ? {} : row, {status:201});
  };
  return {send, writes};
}

test("a pilot preflight checks one existing account without creating an invitation", async () => {
  const {send,writes} = fixture();
  assert.equal(await prepareEnrollment(env, async () => assert.fail("No prompts in check mode"), send), "checked");
  assert.equal(await prepareEnrollment(write, async () => false, send), "cancelled");
  assert.equal(writes.length, 0);
});

test("refuse the wrong project or window, changed, unconfirmed or banned users and any previous invitation", async () => {
  let calls = 0;
  for (const override of [{ PENPAL_PILOT_TEST_PROJECT_REF: "unknown" }, { PENPAL_PILOT_TEST_MODE: "send" },
    { PENPAL_PILOT_TEST_CLOSES_AT: "2020-01-01T00:00:00Z" }, { PENPAL_PILOT_TEST_OPENS_AT: env.PENPAL_PILOT_TEST_CLOSES_AT }]) {
    await assert.rejects(prepareEnrollment({ ...write, ...override }, yes, async () => { calls++; throw Error(); }));
  }
  assert.equal(calls,0);
  const changed = { ...user, email: "other@penpal.example.test" };
  for (const {send,writes} of [fixture([changed]),fixture([user,changed]),fixture([{...user,is_anonymous:true}]),
    fixture([{...user,email_confirmed_at:null}]),fixture([{...user,banned_until:"2099-01-01T00:00:00Z"}]),
    fixture([user],[{owner_id:owner}]),fixture([user],{})]) {
    await assert.rejects(prepareEnrollment(write, yes, send));
    assert.equal(writes.length,0);
  }
});

test("operator confirmation permits only an invitation and a malformed reply is never retried", async () => {
  for (const incomplete of [false,true]) {
    const {send,writes} = fixture([user],[],incomplete);
    const operation = prepareEnrollment(write,yes,send);
    if (incomplete) await assert.rejects(operation);
    else assert.equal(await operation, "inserted");
    assert.deepEqual(writes,[{owner_id:owner,cohort:"trca-february",opens_at:env.PENPAL_PILOT_TEST_OPENS_AT,
      closes_at:env.PENPAL_PILOT_TEST_CLOSES_AT}]);
  }
});
