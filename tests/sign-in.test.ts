import assert from "node:assert/strict";
import test from "node:test";
import { registrationMode, signInPath } from "../lib/sign-in.ts";

test("outside the pilot registration follows the configured mode and defaults to open", () => {
  assert.equal(registrationMode(undefined, false), "open");
  assert.equal(registrationMode("open", false), "open");
  assert.equal(registrationMode("existing-only", false), "existing-only");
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
