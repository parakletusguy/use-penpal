import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";

const ALICE = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
const BOB = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
const PROJECT = "639dd174-2504-4473-8741-8aad43a930e3";
const JOB = "b997c1a4-ae98-4a14-85f7-c00d14228de9";
const QUOTA_JOB = "d3b35e71-c178-4398-8ad7-a3a2bc211449";

test("research rows are visible only to their owner and verification is a server-only write", async (t) => {
  const pg = new PGlite({ extensions: { pg_trgm, vector } });
  t.after(() => pg.close());
  // Model the Supabase roles and session helpers while executing the real migration in Postgres.
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    grant usage on schema auth to authenticated;
  `);
  const migration = new URL("../supabase/migrations/20261127223611_first_research_workflow.sql", import.meta.url);
  await pg.exec(await readFile(migration, "utf8"));
  const discoveryMigration = new URL("../supabase/migrations/20261203011304_research_discovery_jobs.sql", import.meta.url);
  await pg.exec(await readFile(discoveryMigration, "utf8"));
  const discoveryBudget = new URL("../supabase/migrations/20261203011312_discovery_attempt_budget.sql", import.meta.url);
  await pg.exec(await readFile(discoveryBudget, "utf8"));
  const doiMigration = new URL("../supabase/migrations/20261203012045_doi_source_identity.sql", import.meta.url);
  await pg.exec(await readFile(doiMigration, "utf8"));
  const manualMigration = new URL("../supabase/migrations/20261203013046_manual_source_provenance.sql", import.meta.url);
  await pg.exec(await readFile(manualMigration, "utf8"));
  await pg.query("insert into auth.users values ($1), ($2)", [ALICE, BOB]);
  await pg.exec("set role service_role");
  await pg.query(`insert into public.research_projects (id,owner_id,title,pathway,mode,consent_version)
      values ($1,$2,'Example project','undergraduate','proposal','research-discovery-v1')`, [PROJECT, ALICE]);
  await pg.exec("reset role");
  const citationStyleMigration = new URL("../supabase/migrations/20261203014111_project_citation_style.sql", import.meta.url);
  await pg.exec(await readFile(citationStyleMigration, "utf8"));
  const duplicateMigration = new URL("../supabase/migrations/20261203065345_source_duplicate_review.sql", import.meta.url);
  await pg.exec(await readFile(duplicateMigration, "utf8"));
  const sourceTexts = new URL("../supabase/migrations/20261203070413_project_source_texts.sql", import.meta.url);
  await pg.exec(await readFile(sourceTexts, "utf8"));
  const publicationMigration = new URL("../supabase/migrations/20261203133931_research_source_publication_status.sql", import.meta.url);
  await pg.exec(await readFile(publicationMigration, "utf8"));
  assert.deepEqual((await pg.query("select citation_style from public.research_projects")).rows, [{ citation_style: "apa" }]);
  await pg.exec("set role service_role");
  await assert.rejects(pg.query("update public.research_projects set citation_style = 'invented'"), /check constraint/);
  await pg.query("update public.research_projects set citation_style = 'harvard1' where id = $1", [PROJECT]);
  const insert = `insert into public.research_sources
    (project_id,owner_id,provider_work_id,source_key,record,verification)
    values ($1,$2,'W123',repeat('a',64),'{}','unresolved')`;
  await pg.query(insert, [PROJECT, ALICE]);
  await assert.rejects(pg.query(insert, [PROJECT, ALICE]), /duplicate/);
  await assert.rejects(pg.query(insert.replace("W123", "W456").replace("repeat('a'", "repeat('b'"), [PROJECT, BOB]), /foreign key/);
  const metadataInsert = `insert into public.research_sources (project_id,owner_id,source_key,record,verification)
    values ($1,$2,repeat($3,64),$4,'unresolved') returning id`;
  const crossref = { provider: "crossref", doi: "10.1234/paper", workId: null };
  const fallback = await pg.query<{ id: string }>(metadataInsert, [PROJECT, ALICE, "c", crossref]);
  await assert.rejects(pg.query(metadataInsert, [PROJECT, ALICE, "c", crossref]), /duplicate/);
  await assert.rejects(pg.query(metadataInsert, [PROJECT, ALICE, "d", { ...crossref, doi: null }]), /check constraint/);
  await assert.rejects(pg.query("update public.research_sources set verification='verified', reference='{}', verified_at=now() where id=$1",
    [fallback.rows[0].id]), /check constraint/);
  const upgrade = await pg.query("update public.research_sources set provider_work_id='W456', record=$2 where id=$1 returning id",
    [fallback.rows[0].id, { workId: "W456", doi: crossref.doi }]);
  assert.deepEqual(upgrade.rows, fallback.rows);
  const recordPublication = "select public.record_research_source_publication_status($1,$2,$3,$4,$5,$6) as status";
  const publicationArgs = [ALICE, PROJECT, fallback.rows[0].id, crossref.doi, "W456"];
  const crossrefCheck = { crossref: { checkedAt: "2026-12-03T12:00:00.000Z", notices: [{ kind: "correction" }] } };
  const openAlexCheck = { openAlex: { checkedAt: "2026-12-03T11:00:00.000Z", retracted: true } };
  const olderCrossref = { crossref: { checkedAt: "2026-12-03T10:00:00.000Z", notices: [] } };
  assert.deepEqual((await pg.query(recordPublication, [BOB, ...publicationArgs.slice(1), crossrefCheck])).rows, [{ status: null }]);
  assert.deepEqual((await pg.query(recordPublication, [...publicationArgs.slice(0, -1), "W123", crossrefCheck])).rows, [{ status: null }]);
  assert.deepEqual((await pg.query(recordPublication, [...publicationArgs, crossrefCheck])).rows, [{ status: crossrefCheck }]);
  assert.deepEqual((await pg.query(recordPublication, [...publicationArgs, openAlexCheck])).rows,
    [{ status: { ...crossrefCheck, ...openAlexCheck } }]);
  assert.deepEqual((await pg.query(recordPublication, [...publicationArgs, olderCrossref])).rows,
    [{ status: { ...crossrefCheck, ...openAlexCheck } }]);
  const manual = { provider: "manual", title: "Community finance survey", workId: null, doi: null, manualType: "report" };
  const addedManual = await pg.query<{ id: string }>(metadataInsert, [PROJECT, ALICE, "e", manual]);
  await assert.rejects(pg.query(metadataInsert, [PROJECT, BOB, "f", manual]), /foreign key/);
  await assert.rejects(pg.query(metadataInsert, [PROJECT, ALICE, "e", manual]), /duplicate/);
  await assert.rejects(pg.query(metadataInsert, [PROJECT, ALICE, "f", { ...manual, manualType: "unknown" }]), /check constraint/);
  await assert.rejects(pg.query("update public.research_sources set verification='verified', reference='{}', verified_at=now() where id=$1",
    [addedManual.rows[0].id]), /check constraint/);

  const saveSource = `select public.save_research_source($1, $2, repeat($3,64), $4, 'unresolved', null, $5::uuid[]) as result`;
  const savedWork = { ...manual, title: "Rural lending and access to credit in Nigeria", authors: ["Ada Démir"], year: 2024 };
  const incoming = { ...crossref, title: "Rural lending and access to credit: Nigeria", authors: ["Demir, A."], year: 2024 };
  type Result = { result: { source?: { id: string }; candidates?: Array<{ id: string; title: string }> } | null };
  const first = (await pg.query<Result>(saveSource, [ALICE, PROJECT, "f", savedWork, []])).rows[0].result;
  assert.ok(first?.source?.id);
  const similar = (await pg.query<Result>(saveSource, [ALICE, PROJECT, "0", incoming, []])).rows[0].result;
  assert.equal(similar?.candidates?.[0].id, first.source.id);
  assert.equal(similar?.candidates?.[0].title, savedWork.title);
  assert.equal(similar?.source, undefined);
  assert.equal((await pg.query<Result>(saveSource, [BOB, PROJECT, "0", incoming, []])).rows[0].result, null);
  const separate = (await pg.query<Result>(saveSource, [ALICE, PROJECT, "0", incoming, [first.source.id]])).rows[0].result;
  assert.ok(separate?.source?.id);
  assert.notEqual(separate.source.id, first.source.id);
  const repeat = (await pg.query<Result>(saveSource, [ALICE, PROJECT, "0", incoming, []])).rows[0].result;
  assert.equal(repeat?.source?.id, separate.source.id);
  const attach = `insert into public.research_source_texts (
      id, source_id, project_id, owner_id, kind, locator, body, origin, rights_basis, rights_note, attestation)
    values (gen_random_uuid(), $1, $2, $3, 'excerpt', 'Results, page 6', $4, 'pasted', 'licence', $5, 'source-text-v1')
    returning id`;
  const body = "Project evidence\nThe attachment preserves paragraph boundaries.";
  const text = (await pg.query<{ id: string }>(attach, [first.source.id, PROJECT, ALICE, body, "CC BY 4.0"])).rows[0];
  await pg.exec("reset role");
  const evidenceMigration = new URL("../supabase/migrations/20261203071429_research_evidence_search.sql", import.meta.url);
  await pg.exec(await readFile(evidenceMigration, "utf8"));
  const semanticMigration = new URL("../supabase/migrations/20261203115623_evidence_semantic_search.sql", import.meta.url);
  await pg.exec(await readFile(semanticMigration, "utf8"));
  const matrixMigration = new URL("../supabase/migrations/20261203120840_literature_matrix.sql", import.meta.url);
  await pg.exec(await readFile(matrixMigration, "utf8"));
  const claimMigration = new URL("../supabase/migrations/20261203130720_claim_assessments.sql", import.meta.url);
  await pg.exec(await readFile(claimMigration, "utf8"));
  const citationLinkMigration = new URL("../supabase/migrations/20261203132017_citation_link_checks.sql", import.meta.url);
  await pg.exec(await readFile(citationLinkMigration, "utf8"));
  await pg.exec("set role service_role");
  const laterBody = "Prior methodology. ".repeat(75) + "\nRural borrowing increased in the second district.";
  const laterText = (await pg.query<{ id: string }>(attach, [first.source.id, PROJECT, ALICE, laterBody, "CC BY 4.0"])).rows[0];
  const embedding = JSON.stringify([1, ...Array<number>(1535).fill(0)]);
  const unrelated = JSON.stringify([0, 1, ...Array<number>(1534).fill(0)]);
  const model = "text-embedding-3-small";
  const writeVectors = "select public.record_research_evidence_embeddings($1, $2, $3, $4)";
  const vectorBatch = [
    { text_id: text.id, passage_no: 1, embedding },
    { text_id: laterText.id, passage_no: 2, embedding: unrelated },
  ];
  await pg.query(writeVectors, [ALICE, PROJECT, model, JSON.stringify(vectorBatch)]);
  const recordLink = "select public.record_research_source_link_checks($1,$2,$3)";
  const separateId = separate.source.id;
  const batch = (status: string, checked_at: string) =>
    JSON.stringify([{ source_id: separateId, doi: incoming.doi, status, checked_at }]);
  await pg.query(recordLink, [PROJECT, BOB, batch("missing", "2026-12-04T00:00:00Z")]);
  assert.equal((await pg.query("select * from public.research_source_link_checks")).rows.length, 0);
  await pg.query(recordLink, [PROJECT, ALICE, batch("missing", "2026-12-03T00:00:00Z")]);
  await pg.query(recordLink, [PROJECT, ALICE, batch("available", "2026-12-02T00:00:00Z")]);
  const writeField = `insert into public.research_matrix_fields
    (project_id, owner_id, source_id, field, status, detail, text_id, passage_no)
    values ($1,$2,$3,'findings','recorded','Evidence finding',$4,1)`;
  await assert.rejects(pg.query(writeField, [PROJECT, ALICE, separate.source.id, text.id]), /foreign key/);
  await assert.rejects(pg.query(writeField, [PROJECT, BOB, first.source.id, text.id]), /foreign key/);
  await pg.query(writeField, [PROJECT, ALICE, first.source.id, text.id]);
  const assess = `insert into public.research_claim_assessments
    (id,owner_id,project_id,source_id,draft_version,paragraph_no,span_start,span_end,claim,text_id,passage_no,
     evidence_access,status,rationale,excerpt,model,assessment_version)
    values (gen_random_uuid(),$1,$2,$3,2,0,0,20,'The attachment records evidence.',$4,1,
    'excerpt',$5,$6,$7,'fixture-model','claim-support-v1') returning id`;
  const owner = [ALICE, PROJECT, first.source.id, text.id];
  const partial = ["partial", "Check the scope.", "Project evidence"];
  const check = (await pg.query<{ id: string }>(assess, [...owner, ...partial])).rows[0];
  await pg.query(assess, [...owner, "unsupported", "Insufficient evidence.", null]);
  for (const status of ["supported", "partial"]) {
    await assert.rejects(pg.query(assess, [...owner, status, "Missing quotation.", null]), /check constraint/);
  }
  await assert.rejects(pg.query(assess, [ALICE, PROJECT, separate.source.id, text.id, ...partial]), /foreign key/);
  await assert.rejects(pg.query(assess, [BOB, PROJECT, first.source.id, text.id, ...partial]), /foreign key/);
  await assert.rejects(pg.query("update public.research_claim_assessments set status='supported'"), /permission denied/);
  const reviewCheck = `update public.research_claim_assessments set reviewer_status='unsupported',
    reviewer_note='The scope differs.', reviewed_at=now(), review_version=1
    where id=$1 and review_version=0 returning status, reviewer_status`;
  assert.deepEqual((await pg.query(reviewCheck, [check.id])).rows, [{ status: "partial", reviewer_status: "unsupported" }]);
  assert.deepEqual((await pg.query(reviewCheck, [check.id])).rows, []);
  await assert.rejects(pg.query("update public.research_matrix_fields set status = 'not-reported'"), /check constraint/);
  const updateField = "update public.research_matrix_fields set detail='Corrected detail', version=2 where version=1 returning version";
  assert.deepEqual((await pg.query(updateField)).rows, [{ version: 2 }]);
  assert.deepEqual((await pg.query(updateField)).rows, []);
  const meaning = "select text_id, passage_no, body from public.find_research_evidence_by_meaning($1, $2, $3)";
  const reserveMeaning = "select public.reserve_research_evidence_search($1) as reserved";
  assert.deepEqual((await pg.query(reserveMeaning, [ALICE])).rows, [{ reserved: true }]);
  assert.deepEqual((await pg.query(reserveMeaning, [ALICE])).rows, [{ reserved: false }]);
  await assert.rejects(pg.query(attach, [first.source.id, PROJECT, BOB, body, "CC BY 4.0"]), /foreign key/);
  await assert.rejects(pg.query(attach, [first.source.id, PROJECT, ALICE, body, null]), /check constraint/);
  await assert.rejects(pg.query(attach, [first.source.id, PROJECT, ALICE, "x".repeat(100_001), "CC BY 4.0"]), /check constraint/);

  const enqueue = `insert into public.research_discovery_jobs (id, project_id, owner_id, input, expires_at)
    values ($1, $2, $3, '{"query":"financial inclusion"}', now() + interval '30 seconds')`;
  await assert.rejects(pg.query(enqueue, [JOB, PROJECT, BOB]), /foreign key/);
  await pg.query(enqueue, [JOB, PROJECT, ALICE]);
  await pg.exec("reset role");
  const providerCoverage = new URL("../supabase/migrations/20261203020035_discovery_provider_coverage.sql", import.meta.url);
  await pg.exec(await readFile(providerCoverage, "utf8"));
  assert.deepEqual((await pg.query("select provider_coverage from public.research_discovery_jobs")).rows,
    [{ provider_coverage: null }]);
  await pg.exec("set role service_role");
  await assert.rejects(pg.query(enqueue, [JOB, PROJECT, ALICE]), /duplicate/);
  await assert.rejects(pg.query("update public.research_discovery_jobs set status = 'succeeded'"), /check constraint/);
  await assert.rejects(pg.query("update public.research_discovery_jobs set attempt = 4"), /check constraint/);
  const claim = "select status, error_code from public.claim_discovery_job_attempt($1, $2, 1, 2)";
  const reserve = "select public.reserve_discovery_attempt($1, 2) as reserved";
  assert.deepEqual((await pg.query(claim, [JOB, BOB])).rows, []);
  assert.deepEqual((await pg.query(claim, [JOB, ALICE])).rows, [{ status: "running", error_code: null }]);
  assert.deepEqual((await pg.query(claim, [JOB, ALICE])).rows, []);
  assert.deepEqual((await pg.query(reserve, [ALICE])).rows, [{ reserved: true }]);
  assert.deepEqual((await pg.query(reserve, [ALICE])).rows, [{ reserved: false }]);
  assert.deepEqual((await pg.query(reserve, [BOB])).rows, [{ reserved: true }]);
  await pg.query(enqueue, [QUOTA_JOB, PROJECT, ALICE]);
  assert.deepEqual((await pg.query(claim, [QUOTA_JOB, ALICE])).rows,
    [{ status: "failed", error_code: "discovery_quota_exhausted" }]);
  await pg.query("update public.research_discovery_jobs set status = 'cancelled' where id = $1", [JOB]);
  const lateResult = "update public.research_discovery_jobs set status = 'succeeded', results = '[]' where id = $1 and attempt = 1 and status = 'running' returning status";
  assert.deepEqual((await pg.query(lateResult, [JOB])).rows, []);
  assert.deepEqual((await pg.query(claim, [JOB, ALICE])).rows, []);
  const partialCoverage = { openalex: "searched", crossref: "unavailable" };
  const finish = "update public.research_discovery_jobs set status = 'succeeded', results = '[]', error_code = null, provider_coverage = $2 where id = $1";
  await assert.rejects(pg.query(finish, [QUOTA_JOB, { openalex: "unavailable", crossref: "unavailable" }]), /check constraint/);
  await assert.rejects(pg.query(finish, [QUOTA_JOB, { openalex: "searched" }]), /check constraint/);
  await pg.query(finish, [QUOTA_JOB, partialCoverage]);
  await pg.query("update public.research_discovery_usage set usage_day = usage_day - 1 where owner_id = $1", [ALICE]);
  assert.deepEqual((await pg.query(reserve, [ALICE])).rows, [{ reserved: true }]);
  assert.deepEqual((await pg.query("select attempts from public.research_discovery_usage where owner_id = $1", [ALICE])).rows,
    [{ attempts: 1 }]);

  await pg.exec("set role authenticated");
  await assert.rejects(pg.query(recordPublication, [...publicationArgs, crossrefCheck]), /permission denied/);
  await assert.rejects(pg.query("update public.research_sources set publication_status = '{}'"), /permission denied/);
  await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ALICE]);
  assert.deepEqual((await pg.query("select status from public.research_source_link_checks")).rows, [{ status: "missing" }]);
  await assert.rejects(pg.query(recordLink, [PROJECT, ALICE, "[]"]), /permission denied/);
  assert.deepEqual((await pg.query(`select draft_version, evidence_access, status, reviewer_status, excerpt
    from public.research_claim_assessments order by status`)).rows, [
    { draft_version: 2, evidence_access: "excerpt", status: "partial", reviewer_status: "unsupported", excerpt: "Project evidence" },
    { draft_version: 2, evidence_access: "excerpt", status: "unsupported", reviewer_status: null, excerpt: null },
  ]);
  await assert.rejects(pg.query(reviewCheck, [check.id]), /permission denied/);
  const evidence = "select source_id, text_id, passage_no, locator, kind, body from public.find_research_evidence($1, $2)";
  assert.deepEqual((await pg.query(evidence, [PROJECT, "attachment boundaries"])).rows, [{
    source_id: first.source.id, text_id: text.id, passage_no: 1, locator: "Results, page 6", kind: "excerpt", body,
  }]);
  const filterEvidence = "select text_id from public.find_research_evidence($1, $2, $3)";
  assert.deepEqual((await pg.query(filterEvidence, [PROJECT, "boundaries", separate.source.id])).rows, []);
  assert.deepEqual((await pg.query(filterEvidence, [PROJECT, "boundaries", first.source.id])).rows, [{ text_id: text.id }]);
  assert.deepEqual((await pg.query("select version, detail, text_id from public.research_matrix_fields")).rows,
    [{ version: 2, detail: "Corrected detail", text_id: text.id }]);
  await assert.rejects(pg.query(updateField), /permission denied/);
  assert.deepEqual((await pg.query(meaning, [PROJECT, model, embedding])).rows, [{ text_id: text.id, passage_no: 1, body }]);
  assert.deepEqual((await pg.query(meaning, [QUOTA_JOB, model, embedding])).rows, []);
  assert.deepEqual((await pg.query(meaning, [PROJECT, "different-model", embedding])).rows, []);
  await assert.rejects(pg.query(writeVectors, [ALICE, PROJECT, model, JSON.stringify(vectorBatch)]), /permission denied/);
  await assert.rejects(pg.query(reserveMeaning, [ALICE]), /permission denied/);
  const laterPassages = await pg.query<{ text_id: string; passage_no: number; body: string }>(evidence, [PROJECT, "rural borrowed"]);
  assert.equal(laterPassages.rows.length, 1);
  assert.equal(laterPassages.rows[0].text_id, laterText.id);
  assert.ok(laterPassages.rows[0].passage_no > 1);
  assert.ok(laterBody.includes(laterPassages.rows[0].body));
  assert.deepEqual((await pg.query(evidence, [QUOTA_JOB, "attachment"])).rows, []);
  assert.deepEqual((await pg.query(evidence, [PROJECT, "unmatched topic"])).rows, []);
  assert.equal((await pg.query("select id from public.research_projects")).rows.length, 1);
  assert.deepEqual((await pg.query("select citation_style from public.research_projects")).rows, [{ citation_style: "harvard1" }]);
  await assert.rejects(pg.query("update public.research_projects set citation_style = 'apa'"), /permission denied/);
  assert.deepEqual((await pg.query("select body from public.research_source_texts where id = $1", [text.id])).rows, [{ body }]);
  await assert.rejects(pg.query("delete from public.research_source_texts where id = $1", [text.id]), /permission denied/);
  await assert.rejects(pg.query(attach, [first.source.id, PROJECT, ALICE, body, "CC BY 4.0"]), /permission denied/);
  assert.equal((await pg.query("select id from public.research_sources")).rows.length, 5);
  assert.deepEqual((await pg.query("select status, results from public.research_discovery_jobs where id = $1", [JOB])).rows,
    [{ status: "cancelled", results: null }]);
  assert.deepEqual((await pg.query("select provider_coverage from public.research_discovery_jobs where id = $1", [QUOTA_JOB])).rows,
    [{ provider_coverage: partialCoverage }]);
  await assert.rejects(pg.query("update public.research_sources set verification = 'verified'"), /permission denied/);
  await assert.rejects(pg.query(saveSource, [ALICE, PROJECT, "0", incoming, []]), /permission denied/);
  await assert.rejects(pg.query("update public.research_discovery_jobs set status = 'running'"), /permission denied/);
  await assert.rejects(pg.query("select * from public.research_discovery_usage"), /permission denied/);
  await assert.rejects(pg.query(reserve, [ALICE]), /permission denied/);
  await assert.rejects(pg.query(claim, [JOB, ALICE]), /permission denied/);

  await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [BOB]);
  assert.deepEqual((await pg.query("select status from public.research_source_link_checks")).rows, []);
  assert.deepEqual((await pg.query("select claim from public.research_claim_assessments")).rows, []);
  assert.deepEqual((await pg.query("select detail from public.research_matrix_fields")).rows, []);
  assert.deepEqual((await pg.query(meaning, [PROJECT, model, embedding])).rows, []);
  assert.deepEqual((await pg.query(evidence, [PROJECT, "attachment"])).rows, []);
  assert.deepEqual((await pg.query("select body from public.research_evidence_passages where text_id = $1", [text.id])).rows, []);
  assert.equal((await pg.query("select id from public.research_projects")).rows.length, 0);
  assert.equal((await pg.query("select id from public.research_sources")).rows.length, 0);
  assert.equal((await pg.query("select body from public.research_source_texts")).rows.length, 0);
  assert.equal((await pg.query("select id from public.research_discovery_jobs")).rows.length, 0);
  await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [ALICE]);
  await pg.query("select set_config('request.jwt.claims', $1, false)", ['{"is_anonymous":true}']);
  assert.equal((await pg.query("select id from public.research_sources")).rows.length, 0);
  assert.equal((await pg.query("select body from public.research_source_texts")).rows.length, 0);
  assert.equal((await pg.query("select id from public.research_discovery_jobs")).rows.length, 0);

  await pg.exec("set role anon");
  await assert.rejects(pg.query("select claim from public.research_claim_assessments"), /permission denied/);
  await assert.rejects(pg.query("select detail from public.research_matrix_fields"), /permission denied/);
  await assert.rejects(pg.query(meaning, [PROJECT, model, embedding]), /permission denied/);
  await assert.rejects(pg.query(evidence, [PROJECT, "attachment"]), /permission denied/);
  await assert.rejects(pg.query("select id from public.research_projects"), /permission denied/);
  await assert.rejects(pg.query("select id from public.research_discovery_jobs"), /permission denied/);
  await assert.rejects(pg.query("select body from public.research_source_texts"), /permission denied/);
  await assert.rejects(pg.query(reserve, [ALICE]), /permission denied/);
  await pg.exec("set role service_role");
  await pg.query("delete from public.research_source_texts where id = $1", [text.id]);
  assert.deepEqual((await pg.query("select claim from public.research_claim_assessments")).rows, []);
  assert.equal((await pg.query("select id from public.research_sources where id = $1", [first.source.id])).rows.length, 1);
  assert.deepEqual((await pg.query("select passage_no from public.research_evidence_passages where text_id = $1", [text.id])).rows, []);
  assert.deepEqual((await pg.query("select detail, text_id, passage_no from public.research_matrix_fields")).rows,
    [{ detail: "Corrected detail", text_id: null, passage_no: null }]);
});
