import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { blankMethodsEthics } from "../lib/methods-ethics.ts";
import { mappingIssues, methodsInput, planIssues, updateObjectives, type MethodsPlan, type ObjectiveMapping } from "../lib/methods-plan.ts";
import { blankSamplingPlan, defaultSampleInputs, estimateProportionSample, instrumentStatus, type MethodsInstrument } from "../lib/methods-planning.ts";
import { blankMethodsQualitative, quoteKey, readQuoteSpan, type MethodsQualitative, type QualitativeQuote } from "../lib/methods-qualitative.ts";
import { startingProfile } from "../lib/research-profile.ts";

const owner = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
const stranger = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
const id = (num: number) => "10000000-0000-4000-8000-" + String(num).padStart(12, "0");
const row: ObjectiveMapping = {
  objective: "Describe barriers to borrowing", question: "What barriers apply?", hypothesis: "", variable: "",
  method: "Semi-structured interviews", evidence: "Consented interview transcripts", analysis: "Thematic coding",
};
const profile = { ...startingProfile("Household finance"), objectives: [row.objective], questions: [row.question],
  variables: ["Application fees"] };
const plan: MethodsPlan = { rows: [row], design: "qualitative", rationale: "Research focuses on experiences." };

test("methods alignment allows optional hypotheses and catches missing or outdated links", () => {
  assert.deepEqual(planIssues(plan, profile), []);
  assert.deepEqual(mappingIssues(row, "quantitative", profile), ["Choose a measured variable."]);
  const nextProfile = { ...profile, objectives: [row.objective, "Compare lending conditions"], questions: ["What conditions apply?"] };
  assert.deepEqual(planIssues(plan, nextProfile), [
    "Add mappings for the objectives missing from this plan.", "Review the flagged objective mappings.",
  ]);
  const revised = updateObjectives(plan, nextProfile.objectives);
  assert.equal(revised.rows[0], row);
  assert.equal(revised.rows[1].objective, "Compare lending conditions");
  assert.equal(revised.rows[1].question, "");
  assert.deepEqual(mappingIssues(row, "qualitative", nextProfile), ["Research question changed in the profile."]);
  assert.equal(methodsInput.safeParse({ version: 0, profileVersion: 1, operationId: id(5), confirm: true, plan }).success, true);
  assert.equal(methodsInput.safeParse({ version: 0, profileVersion: 1, operationId: id(5), confirm: false,
    plan: { ...plan, rows: [row, row] } }).success, false);
});

test("sample size shows rounded targets and explicitly reports infeasible or weak approximations", () => {
  const unbounded = estimateProportionSample(defaultSampleInputs);
  assert.ok(unbounded);
  assert.equal(unbounded.completed, 385);
  assert.equal(unbounded.invitations, null);
  assert.ok(Math.abs(unbounded.base - 384.1458820694) < 0.00001);
  const finite = estimateProportionSample({ ...defaultSampleInputs, population: 1000, response: 60 });
  assert.equal(finite?.completed, 278);
  assert.equal(finite?.invitations, 464);
  assert.equal(finite?.exceedsPopulation, false);
  const limited = estimateProportionSample({ ...defaultSampleInputs, population: 10, response: 50 });
  assert.equal(limited?.completed, 10);
  assert.equal(limited?.invitations, 20);
  assert.equal(limited?.exceedsPopulation, true);
  assert.equal(limited?.smallExpectedCounts, true);
  assert.equal(estimateProportionSample({ ...defaultSampleInputs, population: 1.8 }), null);
  assert.equal(estimateProportionSample({ ...defaultSampleInputs, margin: null }), null);
  assert.equal(estimateProportionSample({ ...defaultSampleInputs, expected: 100 }), null);
});

test("instrument drafts require provenance before showing an evidence receipt, and older methods plans still parse", () => {
  const instrument: MethodsInstrument = { id: id(8), title: "Interview guide", kind: "interview", items: "How did you apply?",
    evidenceSourceId: null, evidenceNote: "" };
  assert.equal(instrumentStatus(instrument), "Unvalidated draft");
  assert.equal(instrumentStatus({ ...instrument, evidenceSourceId: id(9) }), "Unvalidated draft");
  assert.equal(instrumentStatus({ ...instrument, evidenceSourceId: id(9), evidenceNote: "Pretest with review panel." }), "Validation evidence recorded");
  const enriched = { ...plan, rows: [{ ...row, operationalDefinition: "Fees paid at application." }],
    sampling: { ...blankSamplingPlan, size: defaultSampleInputs }, instruments: [instrument] };
  const update = { version: 0, profileVersion: 1, operationId: id(10), confirm: false };
  assert.deepEqual(methodsInput.parse({ ...update, plan: enriched }).plan, enriched);
  assert.deepEqual(methodsInput.parse({ ...update, plan }).plan, plan);
  assert.deepEqual(planIssues({ ...enriched, instruments: [{ ...instrument, evidenceSourceId: id(9) }] }, profile),
    ["Explain what each linked source reports about the instrument."]);
  assert.equal(methodsInput.safeParse({ ...update, plan: { ...enriched, instruments: [instrument, instrument] } }).success, false);
});

test("the researcher can record an ethics decision with or without a supporting file", () => {
  const input = { version: 0, profileVersion: 1, operationId: id(20), confirm: false };
  assert.equal(blankMethodsEthics.approval, "unrecorded");
  assert.equal(Object.keys(blankMethodsEthics.checklist).length, 5);
  const ethics = { ...blankMethodsEthics, approval: "exempt", decisionNote: "Board determination filed under EX-23." };
  for (const attachmentId of [null, id(21)]) {
    const parsed = methodsInput.parse({ ...input, plan: { ...plan, ethics: { ...ethics, attachmentId } } });
    assert.deepEqual(parsed.plan.ethics, { ...ethics, attachmentId });
  }
  assert.equal(methodsInput.safeParse({ ...input, plan: { ...plan, ethics: { ...ethics, approval: "etta-approved" } } }).success, false);
  assert.equal(methodsInput.safeParse({ ...input, plan: { ...plan, ethics: { ...ethics, checklist: {} } } }).success, false);
});

test("qualitative plans hold quotation references and leave code adoption to the researcher", () => {
  const quote: QualitativeQuote = { source_id: id(23), text_id: id(24), passage_no: 1, start: 0, end: 4, digest: "a".repeat(64) };
  const qualitative: MethodsQualitative = { ...blankMethodsQualitative, codes: [{ id: id(25), label: "Reported barrier",
    definition: "", include: "", exclude: "", theme: "Access", state: "suggested", quotes: [quote] }] };
  const input = { version: 0, profileVersion: 1, operationId: id(26), confirm: false };
  assert.deepEqual(methodsInput.parse({ ...input, plan: { ...plan, qualitative } }).plan.qualitative, qualitative);
  assert.deepEqual(planIssues({ ...plan, qualitative }, profile), []);
  const adopted = { ...qualitative, codes: [{ ...qualitative.codes[0], state: "kept" as const }] };
  assert.deepEqual(planIssues({ ...plan, qualitative: adopted }, profile), ["Give each code you keep a label and definition."]);
  assert.equal(methodsInput.safeParse({ ...input, plan: { ...plan, qualitative: { ...qualitative,
    codes: [{ ...qualitative.codes[0], quotes: [{ ...quote, text: "Inserted quote" }] }] } } }).success, false);
  assert.equal(methodsInput.safeParse({ ...input, plan: { ...plan, qualitative: { ...qualitative,
    codes: [{ ...qualitative.codes[0], quotes: [quote, quote] }] } } }).success, false);
  assert.equal(readQuoteSpan("  a🖊b   ", 2, 6), "a🖊b");
  assert.equal(readQuoteSpan("  a🖊b   ", 2, 4), null);
  assert.equal(readQuoteSpan("  a🖊b   ", 0, 2), null);
  assert.notEqual(quoteKey(quote), quoteKey({ ...quote, start: 1 }));
});

test("methods confirmations and ethics files are private and tied to saved revisions", async (t) => {
  const db = new PGlite({ extensions: { pg_trgm, vector } });
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;
  `);
  const folder = new URL("../supabase/migrations/", import.meta.url);
  for (const migration of (await readdir(folder)).filter((filename) => filename.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(migration, folder), "utf8"));
  }
  const project = id(1);
  await db.query("insert into auth.users values ($1),($2)", [owner, stranger]);
  await db.exec("set role service_role");
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version)
    values ($1,$2,'Household finance','masters','proposal','research-discovery-v1')`, [project, owner]);
  await db.query("select public.commit_research_profile($1,$2,0,$3,$4)", [owner, project, id(2), profile]);
  const save = async (user: string, version: number, profileVersion: number, operation: number, confirm: boolean, next = plan) =>
    (await db.query<{ result: { status: string; revision?: { confirmed_at: string | null } } }>(
      "select public.save_research_methods_plan($1,$2,$3,$4,$5,$6,$7) as result",
      [user, project, version, profileVersion, id(operation), next, confirm])).rows[0].result;
  assert.equal((await save(stranger, 0, 1, 10, true)).status, "not-found");
  assert.equal((await save(owner, 0, 0, 10, false)).status, "profile-conflict");
  assert.equal((await save(owner, 0, 1, 10, false)).revision?.confirmed_at, null);
  const confirmed = await save(owner, 1, 1, 11, true);
  assert.equal(confirmed.status, "saved");
  assert.ok(confirmed.revision?.confirmed_at);
  assert.deepEqual(await save(owner, 1, 1, 11, true), confirmed);
  assert.equal((await save(owner, 1, 1, 11, false)).status, "invalid");
  assert.equal((await save(owner, 1, 1, 12, true)).status, "conflict");
  await db.query("select public.commit_research_profile($1,$2,1,$3,$4)", [owner, project, id(3), { ...profile, questions: ["Updated question?"] }]);
  assert.equal((await save(owner, 2, 1, 12, true)).status, "profile-conflict");
  const otherProject = id(18);
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version)
    values ($1,$2,'Second study','masters','proposal','research-discovery-v1')`, [otherProject, owner]);
  const archive = `insert into public.research_manuscript_imports
    (id,project_id,owner_id,file_name,format,size_bytes,sha256,original,state,sections,purpose)
    values ($1,$2,$3,'decision.txt','txt',1,repeat('a',64),decode('61','hex'),$4,'[]'::jsonb,$5)`;
  await db.query(archive, [id(19), project, owner, "archived", "ethics-support"]);
  await db.query(archive, [id(20), otherProject, owner, "archived", "ethics-support"]);
  await db.query(archive, [id(21), project, owner, "needs-text", "programme-guide"]);
  await assert.rejects(db.query(archive, [id(22), project, owner, "needs-text", "ethics-support"]), { code: "23514" });
  const ethics = { ...blankMethodsEthics, approval: "approved" as const, decisionNote: "Recorded from committee letter." };
  for (const attachmentId of [id(20), id(21), id(99)]) {
    await assert.rejects(save(owner, 2, 2, 12, false, { ...plan, ethics: { ...ethics, attachmentId } }), { code: "PT422" });
  }
  const withFile = { ...plan, ethics: { ...ethics, attachmentId: id(19) } };
  assert.equal((await save(owner, 2, 2, 12, false, withFile)).status, "saved");
  assert.equal((await save(owner, 3, 2, 13, false, { ...plan, ethics })).status, "saved");
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [stranger]);
  assert.deepEqual((await db.query("select version from public.research_methods_revisions")).rows, []);
  assert.deepEqual((await db.query("select id from public.research_manuscript_imports where purpose = 'ethics-support'")).rows, []);
  await assert.rejects(save(owner, 4, 2, 14, false), { code: "42501" });
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await db.query("select version,profile_version, confirmed_at is not null as confirmed from public.research_methods_revisions order by version")).rows, [
    { version: 1, profile_version: 1, confirmed: false }, { version: 2, profile_version: 1, confirmed: true },
    { version: 3, profile_version: 2, confirmed: false },
    { version: 4, profile_version: 2, confirmed: false },
  ]);
  assert.deepEqual((await db.query(`select version,plan #>> '{ethics,attachmentId}' as attachment
    from public.research_methods_revisions where plan ? 'ethics' order by version`)).rows, [
    { version: 3, attachment: id(19) }, { version: 4, attachment: null },
  ]);
  await assert.rejects(db.query("select original from public.research_manuscript_imports where id = $1", [id(19)]), { code: "42501" });
  await db.exec("reset role; set role service_role");
  await db.query("select public.manage_research_project($1,$2,0,$3,'trash',null)", [owner, project, id(15)]);
  assert.equal((await save(owner, 4, 2, 16, false)).status, "not-found");
  await db.exec("reset role; set role authenticated");
  assert.deepEqual((await db.query("select version from public.research_methods_revisions")).rows, []);
});
