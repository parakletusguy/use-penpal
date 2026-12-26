import assert from "node:assert/strict";
import test from "node:test";
import { ettaPlans, structuredPlan } from "../lib/etta-policy.ts";
import { startingProfile } from "../lib/research-profile.ts";
import { writingDisclosure } from "../lib/writing-disclosure.ts";
import { writingConsent, writingRequest, writingSuggestionVersion, type PreviewWritingInput } from "../lib/writing-suggestions.ts";

const project = { id: crypto.randomUUID(), mode: "proposal" as const };
const profile = { version: 3, changed_fields: [], created_at: "", profile: {
  ...startingProfile("Contact writer+staff@example.test for details"),
  terms: ["learning", "enrolment"], problem: "private problem", institution: "private institution",
  objectives: ["A", "B", "C", "private objective"],
  citedRules: ["methods", "literature"].map(chapterId => ({ id: crypto.randomUUID(), sourceId: crypto.randomUUID(),
    chapterId, locator: "private locator", requirement: "Use " + chapterId })),
} };
const selection = { section: "Methods", sectionId: "methods", original: "A randomly selected sample." };
const options: PreviewWritingInput = { action: "preview", mode: "clarity", version: 2, includeContext: false,
  abstractSourceId: null, span: { paragraph: 1, from: 0, to: selection.original.length } };
const titles = ["A local study", "Feedback at editor@example.test"];

test("writing preview defaults to the passage, keeps consent separate and uses the current skill", () => {
  const disclosure = writingDisclosure(project, profile, selection, titles, undefined, options);
  assert.ok(disclosure);
  assert.deepEqual(disclosure.input, { selection: selection.original, sourceTitles: [], abstract: null, context: null });
  assert.equal(structuredPlan("writing-suggestion", disclosure.input).version, writingSuggestionVersion);
  assert.equal(writingConsent, ettaPlans["writing-suggestion"].version);
  assert.equal(writingRequest.safeParse(options).success, true);
  assert.equal(writingRequest.safeParse({ ...options, consent: writingConsent }).success, false);
  assert.equal(writingRequest.safeParse({ ...options, action: "generate", fingerprint: disclosure.fingerprint, id: crypto.randomUUID() }).success, false);
});

test("opted-in context contains only listed fields, masks email and keeps quotations intact", () => {
  const request = { ...options, includeContext: true, abstractSourceId: crypto.randomUUID() };
  const disclosure = writingDisclosure(project, profile, selection, titles, "Verbatim passage", request);
  assert.ok(disclosure);
  assert.deepEqual(disclosure.input.context?.documentRules, ["Use methods"]);
  assert.equal(disclosure.input.context?.topic, "Contact [email removed] for details");
  assert.deepEqual(disclosure.input.sourceTitles, [titles[0], "Feedback at [email removed]"]);
  assert.equal(disclosure.input.abstract, "Verbatim passage");
  assert.doesNotMatch(JSON.stringify(disclosure), /@|private|literature/);
  assert.equal(writingDisclosure(project, profile, { ...selection, original: "Name.lastname@example.org" }, titles, undefined, options), null);
  assert.equal(writingDisclosure(project, profile, selection, titles, "Write to ada@uni.example", request), null);
});

test("reviewed content cannot silently change project, profile, selection, citation, evidence, mode or scope", () => {
  const request = { ...options, includeContext: true };
  const fingerprint = writingDisclosure(project, profile, selection, titles, undefined, request)?.fingerprint;
  assert.ok(fingerprint);
  const confirmed = { ...request, action: "generate", fingerprint, consent: writingConsent, id: crypto.randomUUID() } as const;
  assert.equal(writingDisclosure(project, profile, selection, titles, undefined, confirmed)?.fingerprint, fingerprint);
  for (const changed of [
    writingDisclosure({ ...project, id: crypto.randomUUID() }, profile, selection, titles, undefined, request),
    writingDisclosure(project, { ...profile, version: 4 }, selection, titles, undefined, request),
    writingDisclosure(project, profile, { ...selection, original: "An altered sentence" }, titles, undefined, request),
    writingDisclosure(project, profile, selection, ["New title"], undefined, request),
    writingDisclosure(project, profile, selection, titles, "New evidence", { ...request, abstractSourceId: crypto.randomUUID() }),
    writingDisclosure(project, profile, selection, titles, undefined, { ...request, mode: "tone" }),
    writingDisclosure(project, profile, selection, titles, undefined, options),
  ]) {
    assert.ok(changed);
    assert.notEqual(changed.fingerprint, fingerprint);
  }
});
