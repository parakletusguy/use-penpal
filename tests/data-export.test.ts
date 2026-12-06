import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { unzipSync } from "fflate";
import { packageDataExport, type DataSnapshotResult } from "../lib/data-export.ts";

test("account and project export preserve originals and keep other researchers' data out", async (t) => {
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
  const zip = unzipSync(packageDataExport(account, "researcher@example.test"));
  const manifest = JSON.parse(new TextDecoder().decode(zip["penpal-data.json"]));
  assert.equal(manifest.account.email, "researcher@example.test");
  assert.equal(manifest.projects[1].notes[0].body, "Àjọṣepọ̀");
  assert.equal(manifest.originalFiles[1].originalName, "../draft.txt");
  assert.equal(Object.keys(zip).some((path) => path.includes("..") || path.includes(otherFile)), false);
  assert.deepEqual(Buffer.from(zip[`projects/${active}/files/datasets/${datasetId}.csv`]), csv);
  assert.deepEqual(Buffer.from(zip[`projects/${trashed}/files/manuscripts/${fileId}.txt`]), text);
  assert.throws(() => packageDataExport({ ...account, files: [{ ...account.files[0], base64: "" }] }, ""), /file hash/);

  const project = await snapshot(owner, trashed);
  assert.equal(project.status, "ready");
  if (project.status !== "ready") throw new Error("Expected project archive");
  assert.equal(project.data.scope, "project");
  assert.equal(project.data.account, null);
  assert.deepEqual(project.data.projects.map(({ project }) => project.id), [trashed]);
  assert.deepEqual(project.files.map(({ id }) => id), [fileId]);
});
