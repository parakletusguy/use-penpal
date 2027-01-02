import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { zipSync } from "fflate";
import { extractManuscript, matchesManuscriptFormat } from "../lib/manuscript-extraction.ts";
import { appendImportedSections, guessImportMapping } from "../lib/manuscript-import.ts";
import { outlineOf, startManuscript } from "../lib/outline.ts";
import { citedSourceIds } from "../lib/workflow.ts";

const sourceId = "71f69eab-3ef9-41d9-b3ed-d451e4eb30c2";
const operation = "10000000-0000-4000-8000-000000000099";
const encode = (text: string) => new TextEncoder().encode(text);

function samplePdf(text?: string) {
  const page = text ? `BT /F1 12 Tf 20 70 Td (${text}) Tj ET` : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${page.length} >>\nstream\n${page}\nendstream`,
  ];
  let contents = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = contents.length;
    contents += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
    return offset;
  });
  const start = contents.length;
  contents += "xref\n0 6\n0000000000 65535 f \n" +
    offsets.map((offset) => String(offset).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF\n";
  return encode(contents);
}

test("Word import ignores old paragraph properties and flags ambiguous list IDs", async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const document = encode(`<w:document xmlns:w="${ns}"><w:body><w:p><w:pPr>
    <w:numPr><w:numId w:val="2"/></w:numPr>
    <w:pPrChange><w:pPr><w:pStyle w:val="Heading1"/><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr></w:pPrChange>
    </w:pPr><w:r><w:t>Keep this item</w:t></w:r></w:p></w:body></w:document>`);
  const definition = '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>';
  const instance = '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>';
  const read = (entries: string) => extractManuscript(zipSync({
    "word/document.xml": document, "word/numbering.xml": encode(`<w:numbering xmlns:w="${ns}">${entries}</w:numbering>`),
  }), "docx");
  const current = await read(definition + instance);
  assert.equal(current.state, "ready");
  assert.deepEqual(current.sections[0].lists, [{ index: 0, kind: "bullet" }]);
  for (const entries of [definition + definition + instance, definition + instance + instance]) {
    const ambiguous = await read(entries);
    assert.equal(ambiguous.state, "partial");
    assert.equal(ambiguous.sections[0].lists, undefined);
    assert.deepEqual(ambiguous.sections[0].paragraphs, ["Keep this item"]);
  }
});

test("Word import preserves simple list types and warns about unsupported counters and nesting", async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const row = (id: number, level: number) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/>
    <w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>Item ${id}</w:t></w:r></w:p>`;
  const document = encode(`<w:document xmlns:w="${ns}"><w:body>${row(1,0)}${row(1,1)}${row(2,0)}${row(3,0)}${row(0,0)}</w:body></w:document>`);
  const numbering = encode(`<w:numbering xmlns:w="${ns}">
    <w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
    <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
    <w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
  </w:numbering>`);
  const file = zipSync({ "word/document.xml": document, "word/numbering.xml": numbering });
  const result = await extractManuscript(file, "docx");
  assert.equal(result.state, "partial");
  assert.ok(result.notices.some(text => text.includes("list markers")));
  assert.equal(result.sections[0].paragraphs.length, 5);
  assert.deepEqual(result.sections[0].lists, [{ index: 0, kind: "number" }, { index: 2, kind: "bullet" }]);
  const mapped = appendImportedSections(startManuscript("paper","completed"), result.sections,
    [{ kind: "new", title: "List check" }], operation);
  assert.ok(mapped);
  assert.deepEqual(mapped.content.slice(-5).map(block => block.type === "paragraph" && block.attrs?.listKind),
    ["number", undefined, "bullet", undefined, undefined]);
  const missing = await extractManuscript(zipSync({ "word/document.xml": document }), "docx");
  assert.equal(missing.state, "partial");
  assert.equal(missing.sections[0].lists, undefined);
});

test("import extracts DOCX, PDF and TXT with no generated citation or scanned text", async () => {
  const original = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Introduction</w:t></w:r></w:p>
    <w:p><w:r><w:t>Study of rural access (Ada, 2024).</w:t></w:r></w:p></w:body></w:document>`;
  const word = zipSync({ "word/document.xml": encode(original) });
  assert.equal(matchesManuscriptFormat(word, "docx"), true);
  assert.equal(matchesManuscriptFormat(word, "pdf"), false);
  const docx = await extractManuscript(word, "docx");
  assert.equal(docx.state, "ready");
  assert.deepEqual(docx.sections, [{ heading: "Introduction", paragraphs: ["Study of rural access (Ada, 2024)."] }]);

  const pdf = await extractManuscript(samplePdf("Evidence varies by region."), "pdf");
  assert.equal(pdf.state, "ready");
  assert.match(pdf.sections[0].paragraphs.join(" "), /Evidence varies by region/);
  const scanned = await extractManuscript(samplePdf(), "pdf");
  assert.equal(scanned.state, "needs-text");
  assert.deepEqual(scanned.sections, []);

  const txt = await extractManuscript(encode("# Introduction\n\nExisting text\n\n## Methods\n\nPlanned interviews."), "txt");
  assert.deepEqual(txt.sections.map(({ heading }) => heading), ["Introduction", "Methods"]);
});

test("confirmed mapping appends selected text, skips other sections and preserves stable citations", () => {
  const base = startManuscript("masters", "proposal");
  base.content.splice(1, 0, { type: "paragraph",
    content: [{ type: "text", text: "Original body " }, { type: "citation", attrs: { sourceId } }] });
  const outline = outlineOf(base);
  const drafts = [{ heading: "Chapter II: Literature review", paragraphs: ["Mapped text (Example, 2024)."] },
    { heading: "New", paragraphs: ["An additional chapter."] }, { heading: "Omit", paragraphs: ["Unselected content."] }];
  const matched = guessImportMapping(drafts[0].heading, outline);
  assert.deepEqual(matched, { kind: "section", id: "literature" });
  const mapped = appendImportedSections(base, drafts, [matched, { kind: "new", title: "New" }, { kind: "skip" }], operation);
  assert.ok(mapped);
  assert.deepEqual(citedSourceIds(mapped), [sourceId]);
  assert.match(JSON.stringify(mapped), /Mapped text \(Example, 2024\)/);
  assert.doesNotMatch(JSON.stringify(mapped), /Unselected content/);
  assert.equal(outlineOf(mapped).at(-1)?.title, "New");
  assert.equal(appendImportedSections(base, drafts, [{ kind: "section", id: "missing" }, { kind: "skip" }, { kind: "skip" }], operation), null);
});

test("DOCX import preserves table order, flags merged cells, and maps tables into the draft", async () => {
  const para = (text: string, style = "") => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const original = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    ${para("Results", "Heading1")}${para("Before the table.")}${para("District sampling", "Caption")}
    <w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc>${para("District")}</w:tc><w:tc>${para("Sample")}</w:tc></w:tr>
    <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${para("All districts")}</w:tc></w:tr></w:tbl>
    ${para("After the table.")}</w:body></w:document>`;
  const imported = await extractManuscript(zipSync({ "word/document.xml": encode(original) }), "docx");
  assert.equal(imported.state, "partial");
  assert.ok(imported.notices.some((notice) => notice.includes("Merged Word cells")));
  const document = appendImportedSections(startManuscript("masters", "completed"), imported.sections, [{ kind: "section", id: "results" }], operation);
  assert.ok(document);
  const position = document.content.findIndex(({ type }) => type === "manuscriptTable");
  assert.deepEqual(document.content[position], { type: "manuscriptTable", attrs: { caption: "District sampling", firstRowHeader: true,
    rows: [["District", "Sample"], ["All districts", ""]] } });
  assert.match(JSON.stringify(document.content[position - 1]), /Before the table/);
  assert.match(JSON.stringify(document.content[position + 1]), /After the table/);
});

test("archives protect original bytes and mapping produces one project-owned revision", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    grant usage on schema auth to authenticated;
  `);
  for (const file of ["20261127223611_first_research_workflow.sql", "20261203014111_project_citation_style.sql",
    "20261204062251_research_project_revisions.sql", "20261204064024_research_manuscript_imports.sql"]) {
    await db.exec(await readFile(new URL("../supabase/migrations/" + file, import.meta.url), "utf8"));
  }
  const owner = "25396854-6d9e-4a98-8fba-4a706fbe4cbf";
  const stranger = "ff173eaa-4b83-48b8-9d68-53b02a27b02e";
  const project = "639dd174-2504-4473-8741-8aad43a930e3";
  const importId = "701cfff6-37d5-4f9b-af42-91b7c92171ac";
  const bytes = Buffer.from("Original document");
  const sections = [{ heading: "Introduction", paragraphs: ["Original document"] }];
  const mapped = [{ kind: "section" as const, id: "introduction" }];
  const base = startManuscript("undergraduate", "proposal");
  await db.query("insert into auth.users values ($1),($2)", [owner, stranger]);
  await db.query(`insert into public.research_projects(id,owner_id,title,pathway,mode,consent_version,draft)
    values ($1,$2,'Imported study','undergraduate','proposal','research-discovery-v1',$3)`, [project, owner, base]);
  await db.exec("set role service_role");
  assert.deepEqual((await db.query(`select encode(
    (jsonb_populate_record(null::public.research_manuscript_imports, $1)).original, 'hex') as original`,
  [{ original: "\\x" + bytes.toString("hex") }])).rows, [{ original: bytes.toString("hex") }]);
  await db.query(`insert into public.research_manuscript_imports
    (id, project_id, owner_id, file_name, format, size_bytes, sha256, original, state, sections)
    values ($1,$2,$3,'draft.txt','txt',$4,repeat('a',64),$5,'ready',$6)`,
  [importId, project, owner, bytes.length, bytes, JSON.stringify(sections)]);
  const document = appendImportedSections(base, sections, mapped, operation);
  const apply = async (who: string, op: string) =>
    (await db.query<{ result: unknown }>("select public.apply_research_manuscript_import($1,$2,$3,0,$4,$5,$6) as result",
      [who, project, importId, op, document, JSON.stringify(mapped)])).rows[0].result;
  assert.deepEqual(await apply(stranger, operation), { status: "not-found" });
  assert.deepEqual(await apply(owner, operation), { status: "saved", version: 1 });
  assert.deepEqual(await apply(owner, operation), { status: "saved", version: 1 });
  assert.deepEqual(await apply(owner, sourceId), { status: "conflict" });
  assert.deepEqual((await db.query("select import_id,version from public.research_manuscript_import_applications")).rows,
    [{ import_id: importId, version: 1 }]);
  assert.deepEqual((await db.query("select encode(original,'hex') as file from public.research_manuscript_imports")).rows,
    [{ file: bytes.toString("hex") }]);
  await db.exec("reset role; set role authenticated");
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [stranger]);
  assert.deepEqual((await db.query("select id from public.research_manuscript_imports")).rows, []);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
  assert.deepEqual((await db.query("select id from public.research_manuscript_imports")).rows, [{ id: importId }]);
  await assert.rejects(db.query("select original from public.research_manuscript_imports"), /permission denied/);
  await assert.rejects(apply(owner, operation), /permission denied/);
});
