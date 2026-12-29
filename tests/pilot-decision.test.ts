import assert from "node:assert/strict";
import test from "node:test";
import type { PilotEnrollment } from "../lib/pilot-consent.ts";
import { confirmPilotDecision } from "../lib/pilot-decision.ts";

const active: PilotEnrollment = {
  cohort: "trca-january", status: "participating", rating: 3, canRate: true,
  opensAt: "2027-01-01T00:00:00Z", closesAt: "2027-01-31T00:00:00Z", consentedAt: "2027-01-02T00:00:00Z",
};
const withdrawn: PilotEnrollment = { ...active, status: "withdrawn", rating: null, canRate: false };
const interrupted = async () => { throw new Error("Connection closed"); };

test("an interrupted pilot change reads the current state once without another write", async () => {
  for (const action of ["join", "withdraw"] as const) {
    let writes = 0;
    let reads = 0;
    const result = await confirmPilotDecision({ action }, () => {
      writes++;
      return interrupted();
    }, async () => {
      reads++;
      return action === "join" ? active : withdrawn;
    });
    assert.equal(result, "saved");
    assert.deepEqual([writes, reads], [1, 1]);
  }
});

test("a missing confirmation never revives a withdrawn invitation or assumes withdrawal", async () => {
  assert.equal(await confirmPilotDecision({ action: "join" }, interrupted, async () => withdrawn), "uncertain");
  assert.equal(await confirmPilotDecision({ action: "withdraw" }, interrupted, async () => active), "uncertain");
  assert.equal(await confirmPilotDecision({ action: "join" }, interrupted, async () => null), "uncertain");
  assert.equal(await confirmPilotDecision({ action: "withdraw" }, interrupted, interrupted), "uncertain");
});

test("rating recovery checks the exact score and current participation", async () => {
  const change = { action: "rate", rating: 3 } as const;
  const failed = async () => ({ data: null, error: "transport" });
  assert.equal(await confirmPilotDecision(change, failed, async () => active), "saved");
  assert.equal(await confirmPilotDecision(change, failed, async () => ({ ...active, rating: 2 })), "uncertain");
  assert.equal(await confirmPilotDecision(change, failed, async () => withdrawn), "uncertain");
});

test("explicit pilot decisions are final and do not trigger a second lookup", async () => {
  let reads = 0;
  for (const data of ["saved", "unavailable", "not-invited"]) {
    const result = await confirmPilotDecision({ action: "join" }, async () => ({ data, error: null }),
      async () => { reads++; return active; });
    assert.equal(result, data === "saved" ? "saved" : "unavailable");
  }
  assert.equal(reads, 0);
});
