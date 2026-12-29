import assert from "node:assert/strict";
import test from "node:test";
import { registrationMode, signInPath } from "../lib/sign-in.ts";

test("outside the pilot registration follows the configured mode and defaults to open", () => {
  assert.equal(registrationMode(undefined, false), "open");
  assert.equal(registrationMode("open", false), "open");
  assert.equal(registrationMode("existing-only", false), "existing-only");
});

test("only a recognized study deployment defaults to returning accounts outside a pilot", () => {
  const study = "penpal-academic-benchmark-82zu1toh7-example-team.vercel.app";
  assert.equal(registrationMode(undefined, false, study), "existing-only");
  assert.equal(registrationMode("existing-only", false, study), "existing-only");
  assert.equal(registrationMode("open", false, study), "open");
  assert.equal(registrationMode("open", true, study), "existing-only");
  assert.equal(registrationMode("", false, study), "invalid");
  for (const host of ["usepenpal.com", "use-penpal-82zu1toh7-example-team.vercel.app", study + ".invalid"]) {
    assert.equal(registrationMode(undefined, false, host), "open");
  }
});

test("an active pilot limits sign-in to existing accounts even with open or omitted registration", () => {
  for (const mode of [undefined, "open", "existing-only"]) {
    assert.equal(registrationMode(mode, true), "existing-only");
  }
});

test("invalid registration settings stop new code requests even during a pilot", () => {
  for (const invalid of ["", " ", "1", "existing-only ", "OPEN", "false"]) {
    assert.equal(registrationMode(invalid, false), "invalid");
    assert.equal(registrationMode(invalid, true), "invalid");
  }
});

test("only the fixed pilot destination may change the sign-in landing page", () => {
  assert.equal(signInPath("pilot"), "/app/settings/pilot");
  for (const value of [null, undefined, "", "pilot/", ["pilot"], "//example.test", "https://example.test", "/app/settings/pilot"]) {
    assert.equal(signInPath(value), "/app");
  }
});
