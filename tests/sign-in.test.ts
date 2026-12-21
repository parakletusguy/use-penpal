import assert from "node:assert/strict";
import test from "node:test";
import { registrationMode, signInPath } from "../lib/sign-in.ts";

test("registration remains open by default and rejects unknown settings", () => {
  assert.equal(registrationMode(undefined), "open");
  assert.equal(registrationMode("open"), "open");
  assert.equal(registrationMode("existing-only"), "existing-only");
  for (const invalid of ["", " ", "1", "existing-only ", "OPEN", "false"]) {
    assert.equal(registrationMode(invalid), "invalid");
  }
});

test("only the fixed pilot destination may change the sign-in landing page", () => {
  assert.equal(signInPath("pilot"), "/app/settings/pilot");
  for (const value of [null, undefined, "", "pilot/", ["pilot"], "//example.test", "https://example.test", "/app/settings/pilot"]) {
    assert.equal(signInPath(value), "/app");
  }
});
