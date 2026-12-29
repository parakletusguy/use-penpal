import assert from "node:assert/strict";
import test from "node:test";
import { pilotFirstWeekEnd, practiceProject } from "../lib/pilot-consent.ts";

const first = { id: "a", title: "Practice" };
const second = { id: "b", title: "Practice" };

test("pilot shortcuts only default to a single available project", () => {
  assert.equal(practiceProject(null, null), null);
  assert.equal(practiceProject([], null), null);
  assert.equal(practiceProject([first], null), first);
  assert.equal(practiceProject([first, second], null), null);
});

test("pilot selection uses the project ID and never silently switches to a different project", () => {
  assert.equal(practiceProject([second, first], first.id), first);
  assert.equal(practiceProject([second], first.id), null);
  assert.equal(practiceProject([second], ""), null);
  assert.equal(practiceProject(null, first.id), null);
});

test("pilot first-week target uses 168 elapsed hours and stops at cohort close", () => {
  const consent = "2027-01-02T10:20:00+01:00";
  assert.equal(pilotFirstWeekEnd(consent, "2027-02-01T00:00:00Z"), "2027-01-09T09:20:00.000Z");
  assert.equal(pilotFirstWeekEnd(consent, "2027-01-03T01:00:00+01:00"), "2027-01-03T00:00:00.000Z");
});
