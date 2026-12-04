import { NextResponse } from "next/server";
import { methodsInput, planIssues } from "@/lib/methods-plan";
import { quoteKey } from "@/lib/methods-qualitative";
import { qualitativeQuotes, resolveMethodsQuotes } from "@/lib/methods-quotations";
import { readMethodsHistory, readMethodsWorkspace, saveMethodsPlan } from "@/lib/methods-revisions";
import { getProject, listCitedSources } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => reply({ error: "Project not found." }, 404);
const profileChanged = () => reply({ error: "The research profile changed. Reopen the methods workspace before confirming." }, 409);

export async function GET(request: Request, { params }: Context) {
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to review this methods plan." }, 401);
    const project = await getProject(session, id);
    if (!project) return missing();
    const query = new URL(request.url).searchParams;
    if (query.get("history") === "1") return reply({ revisions: await readMethodsHistory(session, id) });
    const version = query.get("version");
    if (version !== null) {
      if (!/^[1-9]\d{0,9}$/.test(version) || Number(version) > 2_000_000_000) return reply({ error: "Choose a saved plan revision." }, 400);
      const [revision] = await readMethodsHistory(session, id, Number(version));
      if (!revision) return reply({ error: "Methods plan revision not found." }, 404);
      return reply({ revision, quotePreviews: await resolveMethodsQuotes(session, id, revision.plan.qualitative) });
    }
    return reply(await readMethodsWorkspace(session, project));
  } catch {
    return reply({ error: "The methods plan could not be opened. Try again." }, 503);
  }
}

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send the plan as JSON." }, 415);
  }
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to save this methods plan." }, 401);
    const raw = await request.text();
    if (raw.length > 200_000) return reply({ error: "This methods plan is too large." }, 413);
    let payload: unknown;
    try { payload = JSON.parse(raw); }
    catch { return reply({ error: "The methods plan could not be read." }, 400); }
    const input = methodsInput.safeParse(payload);
    if (!input.success) return reply({ error: "Check the plan fields and try again." }, 400);
    const project = await getProject(session, id);
    if (!project) return missing();

    const current = await readMethodsWorkspace(session, project);
    if (current.profileVersion !== input.data.profileVersion) return profileChanged();
    if (input.data.confirm && planIssues(input.data.plan, current.profile).length) {
      return reply({ error: "Resolve the flagged design and objective mappings before confirming." }, 422);
    }
    const evidenceIds = [...new Set(input.data.plan.instruments?.flatMap(({ evidenceSourceId }) => evidenceSourceId ? [evidenceSourceId] : []))];
    if (evidenceIds.length && (await listCitedSources(session, id, evidenceIds)).length !== evidenceIds.length) {
      return reply({ error: "Choose validation evidence from this project’s saved sources." }, 422);
    }
    const quotePreviews = await resolveMethodsQuotes(session, id, input.data.plan.qualitative);
    const previousQuotes = new Set(qualitativeQuotes(current.revision?.plan.qualitative).map(quoteKey));
    if (qualitativeQuotes(input.data.plan.qualitative).some((quote) => {
      const key = quoteKey(quote);
      return !Object.hasOwn(quotePreviews, key) && !previousQuotes.has(key);
    })) return reply({ error: "Choose a quotation from an available project passage." }, 422);
    const result = await saveMethodsPlan(session, id, input.data);
    if (result.status === "not-found") return missing();
    if (result.status === "profile-conflict") return profileChanged();
    if (result.status === "conflict") return reply({ error: "A newer methods plan is saved. Reopen it before saving changes." }, 409);
    if (result.status !== "saved") return reply({ error: "This methods plan could not be saved." }, 400);
    return reply({ ...result, quotePreviews }, 201);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "PT422") {
      return reply({ error: "Choose a supporting file from this project’s ethics archive." }, 422);
    }
    return reply({ error: "The methods plan could not be saved. Try again." }, 503);
  }
}
