import { strToU8, zipSync } from "fflate";
import { exportPageSizes } from "./export-settings.ts";
import { exportableText, exportTableWidths, type ExportRun, type ExportTable, type ManuscriptExport } from "./manuscript-export.ts";

const main = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relType = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rel = "http://schemas.openxmlformats.org/package/2006/relationships";
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const contentType = "application/vnd.openxmlformats-officedocument.wordprocessingml";
export const docxContentType = contentType + ".document";

const escapeXml = (value: string) => exportableText(value)
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const styles = declaration + `<w:styles xmlns:w="${main}">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:widowControl/><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:after="360" w:line="276" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="000000"/><w:sz w:val="42"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="000000"/><w:sz w:val="32"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="180" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="000000"/><w:sz w:val="27"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Bibliography"><w:name w:val="Bibliography"/><w:basedOn w:val="Normal"/><w:next w:val="Bibliography"/>
    <w:pPr><w:spacing w:after="110"/><w:ind w:left="360" w:hanging="360"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="Caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>
    <w:pPr><w:keepNext/><w:spacing w:before="140" w:after="100"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
    <w:rPr><w:sz w:val="20"/></w:rPr></w:style>
</w:styles>`;

const paragraphStyles = { title: "Title", heading: "Heading1", subheading: "Heading2", body: "Normal", reference: "Bibliography" } as const;
const footer = declaration + `<w:ftr xmlns:w="${main}">
  <w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>
    <w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple>
  </w:p>
</w:ftr>`;

function runXml(run: ExportRun) {
  const properties = (run.bold ? "<w:b/>" : "") + (run.italic ? "<w:i/>" : "");
  const content = run.text.split(/(\r\n|[\r\n\t])/).filter(Boolean).map((part) => {
    if (part === "\t") return "<w:tab/>";
    if (part.startsWith("\r") || part === "\n") return "<w:br/>";
    return '<w:t xml:space="preserve">' + escapeXml(part) + "</w:t>";
  }).join("");
  const runMarkup = `<w:r>${properties ? "<w:rPr>" + properties + "</w:rPr>" : ""}${content}</w:r>`;
  return run.reference ? `<w:hyperlink w:anchor="${escapeXml(run.reference)}">${runMarkup}</w:hyperlink>` : runMarkup;
}

const superscript = '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>';

function footnotesXml(notes: readonly string[]) {
  // Word reserves -1 and 0 for the rules above new and continued footnotes.
  const entries = notes.map((note, index) =>
    `<w:footnote w:id="${index + 1}"><w:p><w:pPr><w:spacing w:after="60" w:line="240" w:lineRule="auto"/></w:pPr>`
    + `<w:r>${superscript}<w:footnoteRef/></w:r>${runXml({ text: " " + note })}</w:p></w:footnote>`).join("");
  return declaration + `<w:footnotes xmlns:w="${main}">
    <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
    <w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
    ${entries}
  </w:footnotes>`;
}

// Use an indented, shaded paragraph below the exact value. Word can keep the
// editable numbers and the bar together when a figure continues on a new page.
function barXml(ratio: number, column: number) {
  const available = column - 216;
  const length = Math.round(available * ratio);
  const fill = length ? '<w:shd w:val="clear" w:fill="006B68"/>' : "";
  return '<w:p><w:pPr>' + fill + '<w:spacing w:before="0" w:after="80" w:line="120" w:lineRule="exact"/>'
    + '<w:ind w:right="' + (length ? available - length : 0) + '"/></w:pPr></w:p>';
}

function tableXml(table: ExportTable, width: number) {
  const columns = exportTableWidths(table, width).map(Math.round);
  const hasHeader = table.headers.length > 0;
  const rows = (hasHeader ? [table.headers, ...table.rows] : table.rows).map((cells, index) => {
    const header = hasHeader && index === 0;
    const bar = header ? undefined : table.bars?.[index - 1];
    return `<w:tr><w:trPr><w:cantSplit/>${header ? "<w:tblHeader/>" : ""}</w:trPr>${cells.map((text, column) =>
      `<w:tc><w:tcPr><w:tcW w:w="${columns[column]}" w:type="dxa"/>${header ? '<w:shd w:fill="EDF4F1"/>' : ""}</w:tcPr>`
      + `<w:p><w:pPr><w:spacing w:after="80" w:line="260" w:lineRule="auto"/></w:pPr>${runXml({ text, bold: header })}</w:p>`
      + (column === 1 && bar !== undefined ? barXml(bar, columns[column]) : "") + "</w:tc>"
    ).join("")}</w:tr>`;
  }).join("");
  const caption = table.caption ? `<w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr>${runXml({ text: table.caption })}</w:p>` : "";
  return caption + `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblBorders><w:bottom w:val="single" w:sz="4" w:color="9EB1A9"/>`
    + '<w:insideH w:val="single" w:sz="4" w:color="D3DED9"/></w:tblBorders><w:tblLayout w:type="fixed"/>'
    + (table.bars ? '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar><w:tblCaption w:val="Bar figure"/>' : "")
    + '</w:tblPr>'
    + '<w:tblGrid>' + columns.map((column) => `<w:gridCol w:w="${column}"/>`).join("") + '</w:tblGrid>' + rows + '</w:tbl>';
}

function numberingXml(groups: Array<"bullet" | "number">) {
  const definitions = ["bullet", "decimal"].map((format, id) =>
    `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0">`
    + `<w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${id ? "%1." : "•"}"/>`
    + '<w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs>'
    + '<w:ind w:left="720" w:hanging="540"/></w:pPr></w:lvl></w:abstractNum>').join("");
  const instances = groups.map((kind, index) =>
    `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="${kind === "bullet" ? 0 : 1}"/>`
    + '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>').join("");
  return declaration + `<w:numbering xmlns:w="${main}">${definitions}${instances}</w:numbering>`;
}

export function renderManuscriptDocx(manuscript: ManuscriptExport) {
  const groups: Array<"bullet" | "number"> = [];
  const notes: string[] = [];
  const page = exportPageSizes[manuscript.pageSize];
  const body = manuscript.blocks.map((block, index) => {
    if (block.kind === "table") return tableXml(block, page.width - 2880);
    if (block.list?.position === 1) groups.push(block.list.kind);
    const list = block.list ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${groups.length}"/></w:numPr>` : "";
    const content = block.runs.map(run => {
      if (!run.footnote) return runXml(run);
      const { number, note } = run.footnote;
      if (number !== notes.length + 1) throw new Error("Footnotes must be numbered in reading order.");
      notes.push(note);
      return `<w:r>${superscript}<w:footnoteReference w:id="${number}"/></w:r>`;
    }).join("");
    const marked = block.bookmark ? `<w:bookmarkStart w:id="${index + 1}" w:name="${escapeXml(block.bookmark)}"/>${content}<w:bookmarkEnd w:id="${index + 1}"/>` : content;
    return `<w:p><w:pPr><w:pStyle w:val="${paragraphStyles[block.kind]}"/>${list}</w:pPr>${marked}</w:p>`;
  }).join("");
  const document = declaration + `<w:document xmlns:w="${main}" xmlns:r="${relType}">
    <w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/>
      <w:pgSz w:w="${page.width}" w:h="${page.height}"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
      <w:pgNumType w:start="1"/>
    </w:sectPr></w:body>
  </w:document>`;
  const types = declaration + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/word/document.xml" ContentType="${docxContentType}.main+xml"/>
    ${groups.length ? `<Override PartName="/word/numbering.xml" ContentType="${contentType}.numbering+xml"/>` : ""}
    ${notes.length ? `<Override PartName="/word/footnotes.xml" ContentType="${contentType}.footnotes+xml"/>` : ""}
    <Override PartName="/word/styles.xml" ContentType="${contentType}.styles+xml"/>
    <Override PartName="/word/footer1.xml" ContentType="${contentType}.footer+xml"/>
    <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  </Types>`;
  const packageRelations = declaration + `<Relationships xmlns="${rel}">
    <Relationship Id="rIdDocument" Type="${relType}/officeDocument" Target="word/document.xml"/>
    <Relationship Id="rIdProperties" Type="${rel}/metadata/core-properties" Target="docProps/core.xml"/>
  </Relationships>`;
  const documentRelations = declaration + `<Relationships xmlns="${rel}">
    ${groups.length ? `<Relationship Id="rIdNumbering" Type="${relType}/numbering" Target="numbering.xml"/>` : ""}
    ${notes.length ? `<Relationship Id="rIdFootnotes" Type="${relType}/footnotes" Target="footnotes.xml"/>` : ""}
    <Relationship Id="rIdStyles" Type="${relType}/styles" Target="styles.xml"/>
    <Relationship Id="rIdFooter" Type="${relType}/footer" Target="footer1.xml"/>
  </Relationships>`;
  const properties = declaration + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
    xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <dc:title>${escapeXml(manuscript.title)}</dc:title>
    <cp:revision>${manuscript.version + 1}</cp:revision>
    <dcterms:modified xsi:type="dcterms:W3CDTF">${escapeXml(manuscript.savedAt)}</dcterms:modified>
  </cp:coreProperties>`;
  return zipSync({
    "[Content_Types].xml": strToU8(types),
    "_rels/.rels": strToU8(packageRelations),
    "word/document.xml": strToU8(document),
    "word/_rels/document.xml.rels": strToU8(documentRelations),
    "word/styles.xml": strToU8(styles),
    ...(groups.length ? { "word/numbering.xml": strToU8(numberingXml(groups)) } : {}),
    ...(notes.length ? { "word/footnotes.xml": strToU8(footnotesXml(notes)) } : {}),
    "word/footer1.xml": strToU8(footer),
    "docProps/core.xml": strToU8(properties),
  }, { level: 6, mtime: new Date(1980, 0, 1) });
}
