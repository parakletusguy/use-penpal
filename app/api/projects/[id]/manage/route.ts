import { NextResponse } from "next/server";
import { projectManagementInput } from "@/lib/project-management";
import { manageProject } from "@/lib/repository";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const missing = () => reply({ error: "Project not found." }, 404);
export const maxDuration = 30;

export async function POST(request: Request, { params }: Context) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply({ error: "This request must come from PenPal." }, 403);
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return reply({ error: "Send this request as JSON." }, 415);
  }
  const { id } = await params;
  if (!projectIdSchema.safeParse(id).success) return missing();
  try {
    const session = await getSession();
    if (!session) return reply({ error: "Sign in again to manage this project." }, 401);
    const raw = await request.text();
    if (raw.length > 2_000) return reply({ error: "This project update exceeds the supported size." }, 413);
    let payload: unknown;
    try { payload = JSON.parse(raw); }
    catch { return reply({ error: "The project update could not be read." }, 400); }
    const input = projectManagementInput.safeParse(payload);
    if (!input.success) return reply({ error: "Check the project action and name." }, 400);
    const result = await manageProject(session, id, input.data);
    if (result.status === "not-found") return missing();
    if (result.status === "conflict") return reply({ error: "This project changed. Reload Your projects and try again." }, 409);
    if (result.status !== "saved") return reply({ error: "This project action could not be used." }, 400);
    return reply({ id: result.id }, input.data.action === "duplicate" ? 201 : 200);
  } catch {
    return reply({ error: "The project update could not be completed. Try again." }, 503);
  }
}
