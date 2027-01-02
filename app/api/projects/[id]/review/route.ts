import { NextResponse } from "next/server";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { exportFindingTargets } from "@/lib/export-readiness";
import { getProject } from "@/lib/repository";
import { reviewDecisionInput } from "@/lib/review-model";
import { buildReview, readReviewReport, saveReviewDecision } from "@/lib/review-store";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => reply({ error: "Project or review finding not found." }, 404);
const conflict = () => reply({ error: "The draft or review changed. Refresh the review before continuing." }, 409);
async function scope({ params }: Context) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  const session = await getSession();
  if (!session) return reply({ error: "Sign in to open the manuscript review." }, 401);
  const project = await getProject(session, id);
  return project ? { session, project } : missing();
}

export async function GET(_request: Request, context: Context) {
  try {
    const selected = await scope(context);
    if (selected instanceof Response) return selected;
    const report = await readReviewReport(selected.session, selected.project);
    return reply({ report, exportTargets: exportFindingTargets(report) });
  } catch { return reply({ error: "The manuscript review could not be opened." }, 503); }
}

export async function PATCH(request: Request, context: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the review decision as JSON." }, 415);
  }
  try {
    const selected = await scope(context);
    if (selected instanceof Response) return selected;
    const bytes = await readBoundedUpload(request, 8000);
    if (!bytes) return reply({ error: "The review decision is too large." }, 413);
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return reply({ error: "The decision could not be read." }, 400); }
    const input = reviewDecisionInput.safeParse(raw);
    if (!input.success) return reply({ error: "Enter a valid review decision." }, 400);
    const { project, session } = selected;
    if (input.data.draftVersion !== project.draft_version) return conflict();
    const report = await buildReview(session, project);
    const finding = report.findings.find(({ key }) => key === input.data.findingKey);
    if (!finding) return conflict();
    if (finding.severity === "critical" && input.data.state === "resolved") {
      return reply({ error: "Correct the critical finding and refresh the review." }, 422);
    }
    const saved = await saveReviewDecision(session, project.id, input.data);
    if (saved.status === "not-found") return missing();
    if (saved.status === "conflict") return conflict();
    if (saved.status !== "saved") return reply({ error: "The decision could not be saved." }, 422);
    return reply(saved);
  } catch { return reply({ error: "The decision could not be saved. Try again." }, 503); }
}
