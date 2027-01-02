import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { unzipSync } from "fflate";
import { packageDataExport, type DataSnapshotResult } from "../lib/data-export.ts";

test("privacy exports and project and account deletions preserve isolation, receipts, and safe retries", async (t) => {
  const db = new PGlite({ extensions: { vector, pg_trgm } });
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;`);
  const migrations = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(migrations)).sort()) await db.exec(await readFile(new URL(name, migrations), "utf8"));

  const uuid = (n: number) => "dcdfaea0-958e-4c78-9724-" + String(n).padStart(12, "0");
  const [owner, other, active, trashed, foreign, draftId, fileId, datasetId, otherFile] = Array.from({ length: 9 }, (_, index) => uuid(index + 1));
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  await db.query(`insert into public.research_projects (id, owner_id, title, pathway, mode, consent_version, lifecycle) values
    ($1,$2,'Mine','paper','proposal','research-discovery-v1','active'),
    ($3,$2,'In my trash','paper','proposal','research-discovery-v1','trashed'),
    ($4,$5,'Someone else’s work','paper','proposal','research-discovery-v1','active')`, [active, owner, trashed, foreign, other]);
  await db.query(`insert into public.research_project_notes (id, project_id, owner_id, title, body) values
    ($1,$2,$3,'Field note','Àjọṣepọ̀')`, [draftId, trashed, owner]);
  const text = Buffer.from("Draft evidence on coastal flooding");
  const csv = Buffer.from("sample,units\nA,4\n");
  const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
  await db.query(`insert into public.research_manuscript_imports
    (id, project_id, owner_id, file_name, format, size_bytes, sha256, original, state, sections) values
    ($1,$2,$3,'../draft.txt','txt',$7,$8,$9,'needs-text','[]'),
    ($4,$5,$6,'private.txt','txt',$7,$8,$9,'needs-text','[]')`,
    [fileId, trashed, owner, otherFile, foreign, other, text.length, digest(text), text]);
  await db.query(`insert into public.research_datasets
    (id, project_id, owner_id, file_name, format, sha256, size_bytes, original, content, row_count, column_count, parser_version)
    values ($1,$2,$3,'data.csv','csv',$4,$5,$6,'{}',1,2,1)`,
    [datasetId, active, owner, digest(csv), csv.length, csv]);

  const snapshot = async (account: string, project: string | null) => (await db.query<{ export: DataSnapshotResult }>(
    "select public.read_research_data_snapshot($1,$2) as export", [account, project])).rows[0].export;
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(() => snapshot(owner, null), /permission denied/);
  }
  await db.exec("set role service_role");
  assert.deepEqual(await snapshot(owner, foreign), { status: "not-found" });
  assert.deepEqual(await snapshot(other, trashed), { status: "not-found" });
  const account = await snapshot(owner, null);
  assert.equal(account.status, "ready");
  if (account.status !== "ready") throw new Error("Expected account archive");
  assert.equal(account.data.scope, "account");
  assert.deepEqual(account.data.projects.map(({ project }) => project.id), [active, trashed]);
  assert.equal(account.files.length, 2);
  const session = { id: owner, email: "researcher@example.test" };
  const zip = unzipSync(packageDataExport(account, session, null));
  const manifest = JSON.parse(new TextDecoder().decode(zip["penpal-data.json"]));
  assert.equal(manifest.account.email, "researcher@example.test");
  assert.equal(manifest.projects[1].notes[0].body, "Àjọṣepọ̀");
  assert.equal(manifest.originalFiles[1].originalName, "../draft.txt");
  assert.equal(Object.keys(zip).some((path) => path.includes("..") || path.includes(otherFile)), false);
  assert.deepEqual(Buffer.from(zip[`projects/${active}/files/datasets/${datasetId}.csv`]), csv);
  assert.deepEqual(Buffer.from(zip[`projects/${trashed}/files/manuscripts/${fileId}.txt`]), text);
  assert.throws(() => packageDataExport({ ...account, files: [{ ...account.files[0], base64: "" }] }, session, null), /file hash/);

  const project = await snapshot(owner, trashed);
  assert.equal(project.status, "ready");
  if (project.status !== "ready") throw new Error("Expected project archive");
  assert.equal(project.data.scope, "project");
  assert.equal(project.data.account, null);
  assert.deepEqual(project.data.projects.map(({ project }) => project.id), [trashed]);
  assert.deepEqual(project.files.map(({ id }) => id), [fileId]);

  await t.test("archive scope must match the signed-in owner and requested project", () => {
    const exported = unzipSync(packageDataExport(project, session, trashed.toUpperCase()));
    assert.equal(JSON.parse(new TextDecoder().decode(exported["penpal-data.json"])).account, null);
    assert.throws(() => packageDataExport(account, { ...session, id: other }, null), /scope/);
    assert.throws(() => packageDataExport(account, session, active), /scope/);
    assert.throws(() => packageDataExport(project, session, null), /scope/);
    assert.throws(() => packageDataExport(project, session, active), /export project/);
    assert.throws(() => packageDataExport(project, { ...session, id: other }, trashed), /export project/);
    const entry = project.data.projects[0];
    const pack = (patch: Partial<typeof project.data>) => packageDataExport(
      { ...project, data: { ...project.data, ...patch } }, session, trashed);
    assert.throws(() => pack({ account: account.data.account }), /scope/);
    assert.throws(() => pack({ projects: [entry, entry] }), /scope/);
    for (const note of [{ owner_id: other }, { project_id: active }]) {
      assert.throws(() => pack({ projects: [{ ...entry, notes: [note] }] }), /export record/);
    }
    const duplicate = { ...account.data, projects: [entry, entry] };
    assert.throws(() => packageDataExport({ ...account, data: duplicate }, session, null), /export project/);
  });

  await t.test("the inventory distinguishes missing reassessment history from an empty list and retained records", () => {
    const extract = (input: typeof account) => {
      const files = unzipSync(packageDataExport(input, session, null));
      return JSON.parse(new TextDecoder().decode(files["penpal-data.json"])).inventory;
    };
    const updated = structuredClone(account);
    updated.data.projects[0].claimReassessments = [];
    assert.deepEqual(extract(updated), { projects: 2, notes: 1, originalFiles: 2,
      claimReassessments: null, missingReassessmentProjectIds: [trashed] });
    updated.data.projects[1].claimReassessments = [];
    assert.equal(extract(updated).claimReassessments, 0);
    const marker = { id: uuid(30), project_id: trashed, owner_id: owner, requires_reviewer: true };
    updated.data.projects[1].claimReassessments = [marker];
    assert.equal(extract(updated).claimReassessments, 1);
    for (const malformed of [null, marker, [{ ...marker, owner_id: other }], [{ id: marker.id }]]) {
      updated.data.projects[1].claimReassessments = malformed;
      assert.throws(() => extract(updated), /reassessment history|export record/);
    }
  });

  await t.test("each original must match exactly one exported file record", () => {
    const [dataset, manuscript] = account.files;
    const pack = (...files: typeof account.files) => packageDataExport({ ...account, files }, session, null);
    assert.throws(() => pack(dataset), /Missing project export file/);
    assert.throws(() => pack(dataset, manuscript, dataset), /file metadata/);
    assert.throws(() => pack({ ...dataset, projectId: trashed }, manuscript), /file metadata/);
    assert.throws(() => pack({ ...dataset, name: "different.csv" }, manuscript), /file metadata/);
    assert.throws(() => pack({ ...dataset, sha256: digest(text), base64: text.toString("base64") }, manuscript), /file metadata/);
    const wrongSize = structuredClone(account);
    wrongSize.data.projects[0].datasets[0].size_bytes++;
    assert.throws(() => packageDataExport(wrongSize, session, null), /file size/);
  });

  const deletionId = uuid(10);
  const requestDeletion = async (accountId: string, projectId: string, operationId = deletionId) => (await db.query<{ id: string | null }>(
    "select public.request_research_project_deletion($1,$2,$3) as id", [accountId, projectId, operationId])).rows[0].id;
  const processDeletion = async (accountId: string) => (await db.query<{ status: string }>(
    "select public.process_research_project_deletion($1,$2) as status", [accountId, deletionId])).rows[0].status;
  assert.equal(await requestDeletion(owner, foreign), null);
  assert.equal(await requestDeletion(owner, trashed), deletionId);
  assert.equal(await requestDeletion(owner, trashed, uuid(11)), deletionId);
  assert.equal(await processDeletion(other), "not-found");
  await db.exec("reset role");
  await db.exec("create table block_deletion (project uuid references public.research_projects(id))");
  await db.query("insert into block_deletion values($1)", [trashed]);
  await db.exec("set role service_role");
  assert.equal(await processDeletion(owner), "failed");
  const unremoved = await snapshot(owner, trashed);
  assert.equal(unremoved.status, "ready");
  if (unremoved.status !== "ready") throw new Error("Failed removal must preserve the archive");
  assert.equal(unremoved.files.length, 1);
  await db.exec("reset role");
  await db.exec("drop table block_deletion");
  await db.exec("set role service_role");
  assert.equal(await processDeletion(owner), "completed");
  assert.equal(await processDeletion(owner), "completed");
  assert.equal(await requestDeletion(owner, trashed), deletionId);
  assert.deepEqual(await snapshot(owner, trashed), { status: "not-found" });
  assert.equal((await snapshot(other, foreign)).status, "ready");
  assert.equal((await db.query("select id from public.research_manuscript_imports where id=$1", [fileId])).rows.length, 0);
  assert.equal((await db.query("select id from public.research_project_notes where id=$1", [draftId])).rows.length, 0);

  await db.query("insert into public.research_feedback(owner_id,id,message) values ($1,$3,'My feedback'),($2,$3,'Private feedback')",
    [owner,other,uuid(12)]);
  const withPrivacy = (await db.query<{ export: DataSnapshotResult }>(
    "select public.read_research_privacy_snapshot($1,null) as export", [owner])).rows[0].export;
  if (withPrivacy.status !== "ready") throw new Error("Expected account archive with privacy history");
  const privacy = withPrivacy.data.account?.privacy as { feedback: { message: string }[]; projectDeletionRequests: { id: string }[] };
  assert.doesNotThrow(() => packageDataExport(withPrivacy, session, null));
  assert.deepEqual(privacy.feedback.map(({ message }) => message), ["My feedback"]);
  assert.deepEqual(privacy.projectDeletionRequests.map(({ id }) => id), [deletionId]);
  await db.exec("set role authenticated");
  await assert.rejects(() => processDeletion(owner), /permission denied/);
  await assert.rejects(() => db.query("select message from public.research_feedback"), /permission denied/);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.equal((await db.query("select id from public.research_project_deletion_requests")).rows.length, 0);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await db.query("select id from public.research_project_deletion_requests")).rows, [{ id: deletionId }]);

  const receiptHash = digest(Buffer.from("test-only receipt"));
  const claim = async (hash: string, attempt: string) => (await db.query<{ owner: string | null }>(
    "select public.claim_research_account_deletion($1,$2) as owner", [hash, attempt])).rows[0].owner;
  const finish = async (attempt: string, completed: boolean) => (await db.query<{ recorded: boolean }>(
    "select public.finish_research_account_deletion($1,$2,$3) as recorded", [receiptHash, attempt, completed])).rows[0].recorded;
  await assert.rejects(() => claim(receiptHash, uuid(13)), /permission denied/);
  await assert.rejects(() => db.query("select * from public.research_account_deletions"), /permission denied/);
  await db.exec("set role service_role");
  await db.query("insert into public.research_account_deletions(receipt_hash,pending_owner_id) values ($1,$2)", [receiptHash,owner]);
  assert.equal(await claim("f".repeat(64), uuid(13)), null);
  assert.equal(await claim(receiptHash, uuid(13)), owner);
  assert.equal(await claim(receiptHash, uuid(14)), null);
  await db.query("update public.research_account_deletions set leased_until=clock_timestamp()-interval '1 second' where receipt_hash=$1", [receiptHash]);
  assert.equal(await claim(receiptHash, uuid(14)), owner);
  assert.equal(await finish(uuid(13), true), false);
  assert.equal(await finish(uuid(14), false), true);
  assert.equal(await claim(receiptHash, uuid(15)), owner);

  // Simulate the hard delete performed by Supabase Auth with the actual application foreign keys in place.
  await db.exec("reset role");
  await db.query("delete from auth.users where id=$1", [owner]);
  await db.exec("set role service_role");
  assert.equal(await finish(uuid(15), true), true);
  const { rows: [completed] } = await db.query<{ pending_owner_id: string | null; completed_at: string | null }>(
    "select pending_owner_id,completed_at from public.research_account_deletions where receipt_hash=$1", [receiptHash]);
  assert.equal(completed.pending_owner_id, null);
  assert.ok(completed.completed_at);
  assert.equal(await claim(receiptHash, uuid(16)), null);
  assert.deepEqual(await snapshot(owner, active), { status: "not-found" });
  assert.equal((await snapshot(other, foreign)).status, "ready");
  for (const table of ["research_datasets", "research_feedback", "research_project_deletion_requests"]) {
    assert.equal((await db.query(`select owner_id from public.${table} where owner_id=$1`, [owner])).rows.length, 0);
  }
});
