import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { readDoiChecks } from "@/lib/citation-links";
import { assessExportReadiness, formatReadinessReport } from "@/lib/export-readiness";
import { docxContentType, renderManuscriptDocx } from "@/lib/manuscript-docx";
import { formatExportWarnings, normalizeManuscript, prepareManuscriptExport } from "@/lib/manuscript-export";
import { getProject, listCitedSources } from "@/lib/repository";
import { readReviewReport } from "@/lib/review-store";
import { readRevision } from "@/lib/revisions";
import { getSession } from "@/lib/supabase";
import { citedSourceIds, draftVersionSchema, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const versionParam = z.string().regex(/^(0|[1-9][0-9]{0,9})$/).transform(Number).pipe(draftVersionSchema);
const formats = z.enum(["preview", "docx", "warnings", "readiness"]);

function disposition(filename: string, fallback: string) {
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) => "%" + character.charCodeAt(0).toString(16));
  return 'attachment; filename="' + fallback + '"; filename*=UTF-8\'\'' + encoded;
}

export async function GET(request: Request, { params }: Context) {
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
      listCitedSources(session, id, ids), ids.length ? readDoiChecks(session, id) : [],
    ]);
    const manuscript = prepareManuscriptExport(project, revision, normalized, sources, checks);
    const savedProject = { ...project, draft: revision.document, draft_version: revision.version, citation_style: revision.citation_style };
    const review = await readReviewReport(session, savedProject, { normalized, sources, checks }).catch(() => null);
    const hasText = normalized.document.content.some((block) => block.type === "paragraph" && block.content?.some((node) =>
      node.type === "text" && /[\p{L}\p{N}]/u.test(node.text)));
    const readiness = assessExportReadiness(revision.version, review, manuscript.warnings, hasText);
    const { eligible, profileVersion, checks: checklist } = readiness;
    const fingerprint = createHash("sha256").update(JSON.stringify([project.id, manuscript, readiness])).digest("hex");
    if (format.data === "preview") {
      const { version, savedAt, style, title, filename, outline, referenceCount, warnings } = manuscript;
      return reply({ version, savedAt, style, title, filename, outline, referenceCount, warnings, fingerprint,
        readiness: { eligible, profileVersion, checks: checklist } });
    }
    if (query.get("preview") !== fingerprint) {
      return reply({ error: "The export preview has changed. Refresh the preview before downloading." }, 409);
    }
    const confirmed = query.get("ready") === "1";
    if (confirmed && !eligible) return reply({ error: "This revision does not meet the readiness checks. Download the draft to keep working." }, 422);
    const downloadHeaders = { ...headers, "X-PenPal-Revision": String(revision.version + 1),
      "X-PenPal-Readiness": confirmed ? "verified-ready" : "draft" };
    if (format.data === "docx") return new Response(new Uint8Array(renderManuscriptDocx(manuscript)), {
      headers: {
        ...downloadHeaders, "Content-Type": docxContentType,
        "Content-Disposition": disposition(manuscript.filename, "penpal-revision-" + (version.data + 1) + ".docx"),
      },
    });
    if (format.data === "readiness") return new Response(formatReadinessReport(manuscript, readiness, confirmed), {
      headers: {
        ...downloadHeaders, "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": disposition(manuscript.filename.replace(/\.docx$/, " - readiness.txt"), "penpal-readiness-report.txt"),
      },
    });
    return new Response(formatExportWarnings(manuscript), {
      headers: {
        ...headers, "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": disposition(manuscript.filename.replace(/\.docx$/, " - warnings.txt"), "penpal-export-warnings.txt"),
      },
    });
  } catch {
    return reply({ error: "The export could not be prepared. Try again." }, 503);
  }
}
