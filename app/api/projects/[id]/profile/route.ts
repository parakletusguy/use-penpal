import { NextResponse } from "next/server";
import { z } from "zod";
import { getProject } from "@/lib/repository";
import { readGuideSources } from "@/lib/manuscript-imports";
import { researchProfileSchema, reviewAreas } from "@/lib/research-profile";
import { listProfileRevisions, profileBaseline, readProfileRevision, readProfileReviews,
  reviewProfileArea, saveResearchProfile } from "@/lib/research-profiles";
import { getSession } from "@/lib/supabase";
import { draftVersionSchema, projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const missing = () => reply({ error: "Project not found." }, 404);
const revisionParam = z.string().regex(/^(0|[1-9][0-9]{0,9})$/).transform(Number).pipe(draftVersionSchema);
const updateInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("save"), version: draftVersionSchema, operationId: z.uuid(), profile: researchProfileSchema }),
  z.strictObject({ action: z.literal("review"), version: draftVersionSchema.min(1), area: z.enum(reviewAreas) }),
]);

export async function GET(request: Request, { params }: Context) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  const query = new URL(request.url).searchParams;
  const version = revisionParam.optional().safeParse(query.get("version") ?? undefined);
  const before = revisionParam.optional().safeParse(query.get("before") ?? undefined);
  if (!version.success || !before.success) return reply({ error: "Invalid profile revision number." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to open this profile." }, 401);
    const project = await getProject(session, id);
    if (!project) return missing();
    if (query.get("history") === "1") return reply(await listProfileRevisions(session, id, before.data));

    const revision = await readProfileRevision(session, id, version.data)
      ?? (version.data === undefined || version.data === 0 ? profileBaseline(project) : null);
    if (!revision) return reply({ error: "Profile revision not found." }, 404);
    const guides = await readGuideSources(session, id, (revision.profile.citedRules ?? []).map(({ sourceId }) => sourceId));
    if (version.data !== undefined) return reply({ revision, guides });
    return reply({ revision, guides, reviews: await readProfileReviews(session, id) });
  } catch {
    return reply({ error: "The research profile could not be loaded." }, 503);
  }
}

export async function PATCH(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send this request as JSON." }, 415);
  }
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  const raw = await request.text();
  if (raw.length > 110_000) return reply({ error: "This profile exceeds the supported size." }, 413);
  let payload: unknown;
  try { payload = JSON.parse(raw); }
  catch { return reply({ error: "The profile update could not be read." }, 400); }
  const input = updateInput.safeParse(payload);
  if (!input.success) return reply({ error: "Check the profile fields and try again." }, 400);
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to save this profile." }, 401);
    const project = await getProject(session, id);
    if (!project) return missing();
    if (input.data.action === "review") {
      const review = await reviewProfileArea(session, id, input.data.area, input.data.version);
      return review ? reply({ review }) : reply({ error: "The review flags changed. Load the latest profile before marking them reviewed." }, 409);
    }
    const saved = await saveResearchProfile(session, project, input.data);
    if (saved.status === "not-found") return missing();
    if (saved.status === "conflict") return reply({ error: "Another tab saved a newer profile. Your edits are still open in this tab." }, 409);
    if (saved.status === "invalid-guide") return reply({ error: "Choose a programme guide or journal instructions from this project." }, 422);
    if (saved.status === "invalid-chapter") return reply({ error: "Choose an existing section or apply the rule to the entire manuscript." }, 422);
    if (saved.status !== "saved") return reply({ error: "This profile update could not be used." }, 400);
    const [revision, reviews] = await Promise.all([
      readProfileRevision(session, id, saved.version), readProfileReviews(session, id),
    ]);
    const profile = revision ?? profileBaseline(project);
    const guides = await readGuideSources(session, id, (profile.profile.citedRules ?? []).map(({ sourceId }) => sourceId));
    return reply({ revision: profile, guides, reviews });
  } catch {
    return reply({ error: "The profile update could not be completed. Try again." }, 503);
  }
}
