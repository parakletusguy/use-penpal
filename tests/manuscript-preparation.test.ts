import assert from "node:assert/strict";
import test from "node:test";
import type { CitationOption } from "../lib/citations.ts";
import { collectPreparationContext, prepareManuscriptText } from "../lib/manuscript-preparation.ts";
import { startingProfile, type ProfileRevision } from "../lib/research-profile.ts";
import type { Draft } from "../lib/workflow.ts";

const sourceId = "7a63dbb5-969d-405a-a934-a64c92cd42f1";
const otherId = "80239fde-fb20-49e7-802b-06863526ba5d";
const citations = new Map<string, CitationOption>([[sourceId, { id: sourceId, title: "Credit access",
  inline: "(Example, 2024)", bibliography: "Example (2024). Credit access.", status: "verified" }]]);
const heading = (id: string, title: string, level: 1 | 2 = 1): Draft["content"][number] =>
  ({ type: "sectionHeading", attrs: { id, title, level } });
const line = (text: string, cited?: string): Draft["content"][number] => ({
  type: "paragraph", content: [{ type: "text", text },
    ...(cited ? [{ type: "citation" as const, attrs: { sourceId: cited } }] : [])],
});
const draft: Draft = { type: "doc", content: [
  heading("introduction", "Introduction"), line("An unapproved claim."),
  heading("results", "Findings"), heading("district", "District interviews", 2),
  line("Participants described application fees ", sourceId),
  line("A second finding for comparison."),
  line("An unresolved citation ", otherId),
  heading("discussion", "Discussion"), line("A speculative inference."),
] };
const revision: ProfileRevision = { version: 2, changed_fields: [], created_at: "2026-12-04T12:00:00Z", profile: {
  ...startingProfile("Household access to credit"), objectives: ["Describe the cost of applying for credit."],
  methods: "Semi-structured interviews", population: "Rural households", dataStage: "analysed",
} };

test("only approved current findings appear in a review copy and preserve their locations and citations", () => {
  const context = collectPreparationContext(draft, 4, revision, citations);
  assert.deepEqual([context.draftVersion, context.profileVersion], [4, 2]);
  assert.deepEqual(context.findings.map(({ paragraph }) => paragraph), [2, 3]);
  assert.equal(context.skippedFindings, 1);
  assert.equal(prepareManuscriptText(context, "abstract", []), null);
  assert.equal(prepareManuscriptText(context, "conclusion", [1]), null);
  assert.equal(prepareManuscriptText(context, "conclusion", [4]), null);
  const abstract = prepareManuscriptText(context, "abstract", [2]);
  assert.ok(abstract);
  assert.deepEqual(abstract.items.map(({ label }) => label), ["Objectives", "Methods", "Population or setting", "Finding"]);
  assert.deepEqual(abstract.items.at(-1), { label: "Finding", text: "Participants described application fees (Example, 2024)",
    finding: { paragraph: 2, section: "District interviews", sectionId: "district", sourceIds: [sourceId],
      text: "Participants described application fees (Example, 2024)" } });
});

test("a proposal can prepare a title and practise defending its methods without reporting findings", () => {
  const context = collectPreparationContext(draft, 4, { ...revision, profile: { ...revision.profile, dataStage: "proposed" } }, citations);
  assert.equal(context.canUseFindings, false);
  assert.deepEqual(context.findings, []);
  assert.equal(prepareManuscriptText(context, "abstract", []), null);
  assert.equal(prepareManuscriptText(context, "conclusion", []), null);
  assert.deepEqual(prepareManuscriptText(context, "title", [])?.items, [{ label: "Working title", text: "Household access to credit" }]);
  assert.match(prepareManuscriptText(context, "defence", [])?.items[1].label ?? "", /Why was this method/);
  assert.equal(prepareManuscriptText(context, "defence", [])?.items[1].text, "Semi-structured interviews");
});

test("review copies keep manuscript order and disclose missing profile details", () => {
  const context = collectPreparationContext(draft, 4, { ...revision, profile: { ...revision.profile, methods: "" } }, citations);
  const review = prepareManuscriptText(context, "abstract", [3, 2]);
  assert.deepEqual(review?.missing, ["Methods"]);
  assert.deepEqual(review?.items.flatMap(({ finding }) => finding ? [finding.paragraph] : []), [2, 3]);
});
