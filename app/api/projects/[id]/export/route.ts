import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { readDoiChecks } from "@/lib/citation-links";
import { assessExportReadiness, formatReadinessReport, previewBlockers } from "@/lib/export-readiness";
import { defaultExportSettings, exportFilename, exportFormats, exportSettingsSchema, type ExportSettings } from "@/lib/export-settings";
import { docxContentType, renderManuscriptDocx } from "@/lib/manuscript-docx";
import { formatExportWarnings, normalizeManuscript, prepareManuscriptExport } from "@/lib/manuscript-export";
import { pdfFontWarning, renderManuscriptPdf } from "@/lib/manuscript-pdf";
import { tablePlainText } from "@/lib/manuscript-table";
import { getProject, listCitedSources } from "@/lib/repository";
import { readReviewReport } from "@/lib/review-store";
import { readRevision } from "@/lib/revisions";
import { getSession } from "@/lib/supabase";
import { citedSourceIds, draftVersionSchema, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const versionParam = z.string().regex(/^(0|[1-9][0-9]{0,9})$/).transform(Number).pipe(draftVersionSchema);
const formats = z.enum(["preview", ...exportFormats]);

function disposition(filename: string, fallback: string) {
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) => "%" + character.charCodeAt(0).toString(16));
  return 'attachment; filename="' + fallback + '"; filename*=UTF-8\'\'' + encoded;
}

async function runExport(request: Request, { params }: Context, settings: ExportSettings) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return reply({ error: "Project not found." }, 404);
  const query = new URL(request.url).searchParams;
  const version = versionParam.safeParse(query.get("version"));
  const format = formats.safeParse(query.get("format") ?? "preview");
  if (!version.success || !format.success) return reply({ error: "Choose a saved revision and export type." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to export your manuscript." }, 401);
    const project = await getProject(session, id);
    if (!project) return reply({ error: "Project not found." }, 404);
    const revision = await readRevision(session, project, version.data, { expandOutline: false });
    if (!revision) return reply({ error: "Saved revision not found." }, 404);
    const normalized = normalizeManuscript(revision.document, project);
    const ids = citedSourceIds(normalized.document);
    const [sources, checks] = await Promise.all([
      listCitedSources(session, id, ids), readDoiChecks(session, id, ids),
    ]);
    const savedProject = { ...project, draft: revision.document, draft_version: revision.version, citation_style: revision.citation_style };
    const review = await readReviewReport(session, savedProject, { normalized, sources, checks }).catch(() => null);
    const manuscript = prepareManuscriptExport(project, revision, normalized, sources, checks, settings, review);
    let pdfAvailable = true;
    try {
      const warning = pdfFontWarning(manuscript);
      if (warning) manuscript.warnings.push(warning);
    } catch {
      pdfAvailable = false;
      manuscript.warnings.push({ title: "PDF temporarily unavailable", severity: "review", message: "Download the editable DOCX or try the PDF again later." });
    }
    const hasText = normalized.document.content.some((block) => block.type === "manuscriptTable" ? /[\p{L}\p{N}]/u.test(tablePlainText(block.attrs))
      : block.type === "paragraph" && block.content?.some((node) => node.type === "text" && /[\p{L}\p{N}]/u.test(node.text)));
    const readiness = assessExportReadiness(revision.version, review, manuscript.warnings, hasText);
    const { eligible, profileVersion, checks: checklist } = readiness;
    const fingerprint = createHash("sha256").update(JSON.stringify([project.id, manuscript, readiness, pdfAvailable])).digest("hex");
    if (format.data === "preview") {
      const { version, savedAt, style, title, filename, outline, referenceCount, warnings, pageSize } = manuscript;
      // Count saved manuscript content only, excluding tables added by the evidence audit.
      let tableCount = 0, figureCount = 0, footnoteCount = 0;
      for (const block of normalized.document.content) {
        if (block.type === "manuscriptTable") {
          if (block.attrs.figure === "bar") figureCount++;
          else tableCount++;
        } else if (block.type === "paragraph") {
          for (const node of block.content ?? []) if (node.type === "footnote") footnoteCount++;
        }
      }
      return reply({ version, savedAt, style, title, filename, outline, referenceCount, warnings, pageSize, fingerprint, pdfAvailable,
        tableCount, figureCount, footnoteCount, readiness: { eligible, profileVersion, checks: checklist,
          blockers: previewBlockers(version, project.draft_version, review) } });
    }
    if (query.get("preview") !== fingerprint) {
      return reply({ error: "The export preview has changed. Refresh the preview before downloading." }, 409);
    }
    const confirmed = query.get("ready") === "1";
    if (confirmed && !eligible) return reply({ error: "This revision does not meet the readiness checks. Download the draft to keep working." }, 422);
    const downloadHeaders = { ...headers, "X-PenPal-Revision": String(revision.version + 1),
      "X-PenPal-Readiness": confirmed ? "verified-ready" : "draft" };
    if (format.data === "docx" || format.data === "pdf") {
      if (format.data === "pdf" && !pdfAvailable) return reply({ error: "The PDF is temporarily unavailable. You can download the DOCX." }, 503);
      const bytes = format.data === "docx" ? renderManuscriptDocx(manuscript) : await renderManuscriptPdf(manuscript);
      return new Response(new Uint8Array(bytes), { headers: {
        ...downloadHeaders, "Content-Type": format.data === "docx" ? docxContentType : "application/pdf",
        "Content-Disposition": disposition(exportFilename(manuscript.filename, format.data), `penpal-revision-${version.data + 1}.${format.data}`),
      } });
    }
    if (format.data === "readiness") return new Response(formatReadinessReport(manuscript, readiness, confirmed), {
      headers: {
        ...downloadHeaders, "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": disposition(exportFilename(manuscript.filename, "readiness"), "penpal-readiness-report.txt"),
      },
    });
    return new Response(formatExportWarnings(manuscript), {
      headers: {
        ...downloadHeaders, "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": disposition(exportFilename(manuscript.filename, "warnings"), "penpal-export-warnings.txt"),
      },
    });
  } catch {
    return reply({ error: "The export could not be prepared. Try again." }, 503);
  }
}

export function GET(request: Request, context: Context) {
  return runExport(request, context, defaultExportSettings);
}

export async function POST(request: Request, context: Context) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply({ error: "Send export options as JSON." }, 415);
  try {
    const bytes = await readBoundedUpload(request, 16_000);
    if (!bytes) return reply({ error: "Export options are too long." }, 413);
    const parsed = exportSettingsSchema.safeParse(JSON.parse(bytes.toString("utf8")));
    return parsed.success ? runExport(request, context, parsed.data) : reply({ error: "Check the export options and try again." }, 400);
  } catch {
    return reply({ error: "Check the export options and try again." }, 400);
  }
}
