import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { strToU8, zipSync } from "fflate";
import { encodeAnalysisJob, packAnalysisJob } from "../lib/analysis-job.ts";
import { datasetSettings, evaluateDatasetCell, inspectDataset, originalDatasetSettings } from "../lib/dataset.ts";
import { readDatasetFile } from "../lib/dataset-import.ts";

const sample = '\ufeffCode,Amount,Comment\r\n001,100,"two, words"\r\n002,200,"one\nline"\r\n003,300,"He said ""yes"""\r\n004,400,\r\n005,NA,  spaced  \r\n';
const sampleBytes = strToU8(sample);
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
const input = (content: string) => strToU8(content);

test("CSV import preserves exact source cells and previews explicit missing codes and type changes", () => {
  const result = readDatasetFile(sampleBytes, "csv");
  assert.ok("content" in result);
  const { content } = result;
  assert.deepEqual(content.columns.map(({ type }) => type), ["text", "number", "text"]);
  assert.deepEqual(content.rows.map(({ cells }) => cells), [
    ["001", "100", "two, words"], ["002", "200", "one\nline"], ["003", "300", 'He said "yes"'],
    ["004", "400", ""], ["005", "NA", "  spaced  "],
  ]);
  const original = originalDatasetSettings(content);
  const before = inspectDataset(content, original);
  assert.equal(before.dictionary[1].invalid, 1);
  assert.equal(before.dictionary[1].examples[0].row, 6);
  const cleaned = [original[0], { ...original[1], name: "Loan amount", missingTokens: ["NA"] }, { ...original[2], trimText: true }];
  assert.deepEqual(inspectDataset(content, cleaned).preview[4].values, [
    { state: "valid", display: "005" }, { state: "missing", display: "" }, { state: "valid", display: "spaced" },
  ]);
  assert.deepEqual(inspectDataset(content, original), before);
  assert.equal(evaluateDatasetCell("9007199254740993", original[1]).state, "invalid");
  assert.equal(evaluateDatasetCell("1e-400", original[1]).state, "invalid");
  assert.equal(datasetSettings.safeParse(original.map((column) => ({ ...column, included: false }))).success, false);
  assert.throws(() => readDatasetFile(strToU8('x,y\n"unclosed'), "csv"), /unclosed quote/);
  assert.throws(() => readDatasetFile(strToU8("header\n" + "x".repeat(4001)), "csv"), /4,000/);
});

test("Excel import picks a worksheet and reads dates, rich shared strings, errors and sparse records", () => {
  const workbook = zipSync({
    "xl/workbook.xml": input(`<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="First" r:id="r1"/><sheet name="Survey" r:id="r2"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": input(`<Relationships xmlns="${relationships}">
      <Relationship Id="r1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="r2" Type="${office}/worksheet" Target="/xl/worksheets/sheet2.xml"/>
      <Relationship Id="r3" Type="${office}/sharedStrings" Target="sharedStrings.xml"/>
      <Relationship Id="r4" Type="${office}/styles" Target="styles.xml"/>
      <Relationship Id="r5" Type="${office}/worksheet" Target="https://invalid.example/data" TargetMode="External"/>
    </Relationships>`),
    "xl/sharedStrings.xml": input(`<sst xmlns="${main}"><si><r><t>Part </t></r><r><t>one</t></r></si></sst>`),
    "xl/styles.xml": input(`<styleSheet xmlns="${main}"><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`),
    "xl/worksheets/sheet2.xml": input(`<worksheet xmlns="${main}"><sheetData><row r="1">
      ${["Name", "Day", "Approved", "Total"].map((name, index) => `<c r="${"ABCD"[index]}1" t="inlineStr"><is><t>${name}</t></is></c>`).join("")}
      </row><row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" s="1"><v>45292</v></c>
      <c r="C3" t="b"><v>1</v></c><c r="D3"><f>SUM(1,2)</f><v>3</v></c></row>
      <row r="4"><c r="B4" s="1"><v>60</v></c><c r="D4" t="e"><v>#VALUE!</v></c></row></sheetData></worksheet>`),
  });
  assert.deepEqual(readDatasetFile(workbook, "xlsx"), { sheets: ["First", "Survey"] });
  const result = readDatasetFile(workbook, "xlsx", 1);
  assert.ok("content" in result);
  assert.equal(result.sheet, "Survey");
  assert.deepEqual(result.content.rows[0], { number: 3, cells: ["Part one", "2024-01-01", "true", { raw: "Formula cell", issue: "formula" }] });
  const view = inspectDataset(result.content, originalDatasetSettings(result.content));
  assert.equal(view.dictionary[1].type, "date");
  assert.equal(view.dictionary[1].invalid, 1);
  assert.equal(view.dictionary[3].invalid, 2);
  assert.match(view.notices[0], /Empty worksheet rows/);
  assert.throws(() => readDatasetFile(workbook, "xlsx", 2), /Choose a worksheet/);
});

test("analysis packets contain only selected, cleaned columns and distinguish invalid and missing values", () => {
  const parsed = readDatasetFile(sampleBytes, "csv");
  assert.ok("content" in parsed);
  const { content } = parsed;
  const dataset = { id: "9aad7510-9764-477f-823a-000000000004", file_name: "sample.csv", format: "csv" as const,
    sheet_name: null, size_bytes: sampleBytes.length, sha256: "a".repeat(64), row_count: 5, column_count: 3, parser_version: 1,
    created_at: "2026-12-04T00:00:00Z" };
  const settings = originalDatasetSettings(content);
  const chosen = { procedure: "one-sample-t" as const, variables: [2] as [number], nullMean: 0 };
  const original = packAnalysisJob(dataset, 0, content, settings, chosen);
  assert.deepEqual(original.rows, [[100], [200], [300], [400], [{ invalid: true }]]);
  assert.equal(original.columns.length, 1);
  const cleaned = settings.map((setting, index) => index === 1 ? { ...setting, missingTokens: ["NA"] } : setting);
  const saved = packAnalysisJob(dataset, 3, content, cleaned, chosen);
  assert.equal(saved.dataset.revision, 3);
  assert.deepEqual(saved.rows.at(-1), [null]);
  const wire = new TextDecoder().decode(encodeAnalysisJob(saved));
  assert.equal(wire.includes("two, words"), false);
  assert.deepEqual(JSON.parse(wire), saved);
  assert.throws(() => packAnalysisJob(dataset, 3, content, cleaned, { ...chosen, variables: [1] }), /column types/);
  assert.throws(() => packAnalysisJob(dataset, 3, content, cleaned.map((setting) => ({ ...setting, included: false })), chosen), /included columns/);
});

test("dataset originals are immutable and revisions support owner-only history and replay", async (t) => {
  const db = new PGlite({ extensions: { pg_trgm, vector } });
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;`);
  const folder = new URL("../supabase/migrations/", import.meta.url);
  for (const name of (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(name, folder), "utf8"));
  }
  const uuid = (id: number) => "9aad7510-9764-477f-823a-" + String(id).padStart(12, "0");
  const [owner, other, project, dataset] = [1, 2, 3, 4].map(uuid);
  const example = readDatasetFile(sampleBytes, "csv");
  assert.ok("content" in example);
  await db.query("insert into auth.users values ($1),($2)", [owner, other]);
  await db.exec("set role service_role");
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version)
    values ($1,$2,'Data study','masters','proposal','research-discovery-v1')`, [project, owner]);
  const insert = `insert into public.research_datasets(id,project_id,owner_id,file_name,format,sha256,size_bytes,original,content,row_count,column_count,parser_version)
    values ($1,$2,$3,'example.csv','csv',repeat('a',64),$4,$5,$6,5,3,1)`;
  const row = [project, owner, sampleBytes.length, sampleBytes, example.content];
  await db.query(insert, [dataset, ...row]);
  await assert.rejects(db.query(insert, [uuid(9), ...row]), { code: "23505" });
  await assert.rejects(db.query("update public.research_datasets set file_name='changed.csv' where id=$1", [dataset]), { code: "42501" });
  const original = originalDatasetSettings(example.content);
  const settings = original.map((setting, index) => index === 1 ? { ...setting, missingTokens: ["NA"] } : setting);
  const save = async (user: string, version: number, operation: number, columns = settings, restored: number | null = null) =>
    (await db.query<{ result: { status: string; version?: number } }>(
      "select public.save_research_dataset_revision($1,$2,$3,$4,$5,$6,$7) as result",
      [user, project, dataset, version, uuid(operation), JSON.stringify(columns), restored])).rows[0].result;
  assert.equal((await save(other, 0, 10)).status, "not-found");
  assert.deepEqual(await save(owner, 0, 10), { status: "saved", version: 1 });
  assert.deepEqual(await save(owner, 0, 10), { status: "saved", version: 1 });
  assert.equal((await save(owner, 0, 11)).status, "conflict");
  assert.deepEqual(await save(owner, 1, 12, original, 0), { status: "saved", version: 2 });
  assert.equal((await save(owner, 2, 13, original, 1)).status, "invalid");
  assert.deepEqual(await save(owner, 2, 13, settings, 1), { status: "saved", version: 3 });
  assert.equal((await db.query<{ sha: string }>("select encode(original,'hex') as sha from public.research_datasets")).rows[0].sha,
    Buffer.from(sampleBytes).toString("hex"));
  const parameters = { procedure: "descriptive", variables: [2] };
  const begin = async (user: string, run: number, version = 3) => (await db.query<{ status: string }>(
    "select public.begin_research_analysis($1,$2,$3,$4,$5,$6) as status", [user, project, dataset, uuid(run), version, parameters]
  )).rows[0].status;
  const finish = async (user: string, run: number) => (await db.query<{ written: boolean }>(
    "select public.finish_research_analysis($1,$2,$3,$4,'completed',$5,$6) as written",
    [user, project, dataset, uuid(run), { dataset: { id: dataset, revision: 3 } }, { status: "completed", metrics: { mean: 250 } }]
  )).rows[0].written;
  assert.equal(await begin(other, 20), "not-found");
  assert.equal(await begin(owner, 20, 9), "not-found");
  assert.equal(await begin(owner, 20), "started");
  assert.equal(await begin(owner, 20), "existing");
  assert.equal(await begin(owner, 20, 2), "conflict");
  assert.equal(await begin(owner, 21), "busy");
  assert.equal(await finish(other, 20), false);
  assert.equal(await finish(owner, 20), true);
  assert.equal(await finish(owner, 20), false);
  assert.equal(await begin(owner, 21), "started");
  await db.exec("reset role");
  await db.query("update public.research_analysis_runs set created_at = clock_timestamp() - interval '2 minutes' where id=$1", [uuid(21)]);
  await db.exec("set role service_role");
  assert.equal(await finish(owner, 21), false);
  assert.equal(await begin(owner, 22), "started");
  assert.equal((await db.query<{ error_code: string }>("select error_code from public.research_analysis_runs where id=$1", [uuid(21)])).rows[0].error_code,
    "expired");
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
  assert.deepEqual((await db.query("select id from public.research_datasets")).rows, []);
  assert.deepEqual((await db.query("select version from public.research_dataset_revisions")).rows, []);
  assert.deepEqual((await db.query("select id from public.research_analysis_runs")).rows, []);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await db.query("select version from public.research_dataset_revisions order by version")).rows,
    [{ version: 1 }, { version: 2 }, { version: 3 }]);
  await assert.rejects(db.query("select original from public.research_datasets"), { code: "42501" });
  await assert.rejects(save(owner, 3, 14), { code: "42501" });
  assert.deepEqual((await db.query("select dataset_revision,result->'metrics' as metrics from public.research_analysis_runs where status='completed'")).rows,
    [{ dataset_revision: 3, metrics: { mean: 250 } }]);
  await assert.rejects(begin(owner, 23), { code: "42501" });
  await assert.rejects(finish(owner, 22), { code: "42501" });
});
