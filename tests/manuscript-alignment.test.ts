import assert from "node:assert/strict";
import test from "node:test";
import { checkManuscriptAlignment } from "../lib/manuscript-alignment.ts";
import { startingProfile } from "../lib/research-profile.ts";
import type { Draft } from "../lib/workflow.ts";

const heading = (id: string, title: string, level: 1 | 2 = 1): Draft["content"][number] =>
  ({ type: "sectionHeading", attrs: { id, title, level } });
const paragraph = (text: string): Draft["content"][number] => ({ type: "paragraph", content: [{ type: "text", text }] });

test("labelled inconsistencies pair with canonical entries and keep manuscript paragraph locations", () => {
  const draft: Draft = { type: "doc", content: [
    heading("introduction", "Introduction"),
    paragraph("Objective 1: Estimate borrowing rates."),
    paragraph("Objective 2: Identify access barriers!"),
    paragraph("Hypothesis 1: Fees have no association with access."),
    heading("methods", "Planned methodology"),
    heading("recruitment", "Recruitment", 2),
    paragraph("Variable: Borrowing status"),
    paragraph("Key term: Access: a completed loan application."),
    paragraph("We interviewed 12 households."),
    heading("discussion", "Literature discussion"),
    paragraph("Earlier researchers interviewed 200 participants."),
  ] };
  const reviewed = checkManuscriptAlignment(draft, {
    ...startingProfile("Credit access"),
    objectives: ["Objective 1: Map formal credit channels.", "Identify access barriers."],
    hypotheses: ["Higher fees are associated with lower access."],
    variables: ["Borrowing eligibility"], dataStage: "proposed",
    terms: ["Access: ability to apply for a loan.", "Take-up: acceptance of a loan."],
  }, "proposal");
  assert.equal(reviewed.limited, false);
  assert.deepEqual(reviewed.findings.map(({ kind, section, paragraph }) => [kind, section?.id, paragraph]), [
    ["objective", "introduction", 1], ["hypothesis", "introduction", 3],
    ["variable", "recruitment", 4], ["term", "recruitment", 5], ["tense", "recruitment", 6],
  ]);
  assert.equal(reviewed.findings[0].profileText, "Objective 1: Map formal credit channels.");
  assert.equal(reviewed.findings[3].profileText, "Access: ability to apply for a loan.");
});

test("numbered wording drift and future tense appear as review cues for a completed study", () => {
  const draft: Draft = { type: "doc", content: [
    heading("introduction", "Introduction"), paragraph("Objective 1: Determine recruitment rates."),
    heading("methods", "Methods"), paragraph("Objective 1: Determine participation rates."),
    paragraph("We will collect interview responses."),
  ] };
  const report = checkManuscriptAlignment(draft, { ...startingProfile("Study"), dataStage: "analysed" }, "completed");
  assert.deepEqual(report.findings.map(({ title }) => title), [
    "Objective wording varies across sections", "Data collection reads as planned",
  ]);
  assert.match(report.findings[0].message, /Compare with Introduction/);
  assert.deepEqual(checkManuscriptAlignment({ type: "doc", content: [heading("methods", "Methods"),
    paragraph("The study reports survey results.") ] }, startingProfile("Study"), "completed").findings, []);
});

test("the finding limit is explicit and preserves the earliest manuscript locations", () => {
  const draft: Draft = { type: "doc", content: [
    heading("methods", "Methods"), ...Array.from({ length: 42 }, () => paragraph("We interviewed 12 households.")),
  ] };
  const report = checkManuscriptAlignment(draft, startingProfile("Study"), "proposal");
  assert.equal(report.limited, true);
  assert.equal(report.findings.length, 40);
  assert.equal(report.findings.at(-1)?.paragraph, 40);
});
