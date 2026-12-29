import { createHash } from "node:crypto";
import { streamExport } from "@/lib/analysis-export";
import { dataExportInventory, packageDataExport, type DataSnapshotResult } from "@/lib/data-export";
import { getSession, writer } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const reply = (error: string, status: number) => Response.json({ error }, { status, headers });
const unavailable = () => reply("The archive could not be prepared. Try again.", 503);

export async function GET(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return reply("Download your data from PenPal settings.", 403);
  const id = new URL(request.url).searchParams.get("project");
  if (id !== null && !projectIdSchema.safeParse(id).success) return reply("Project not found.", 404);

  try {
    const session = await getSession();
    if (!session) return reply("Sign in again to download your data.", 401);
    const { data, error } = await writer().rpc("read_research_privacy_snapshot", {
      p_owner_id: session.id, p_project_id: id,
    });
    if (error) return unavailable();
    const snapshot = data as DataSnapshotResult | null;
    if (snapshot?.status === "not-found") return reply("Project not found.", 404);
    if (snapshot?.status === "too-large") return reply(id
      ? "This project exceeds the interactive export limit."
      : "This account exceeds the interactive export limit. Try exporting individual projects.", 413);
    if (snapshot?.status !== "ready") return unavailable();
    const archive = packageDataExport(snapshot, session, id);
    const { claimReassessments } = dataExportInventory(snapshot.data);
    const name = id ? `penpal-project-${id}.zip` : "penpal-account-data.zip";
    return new Response(streamExport(archive), { headers: {
      "X-PenPal-Archive-SHA256": createHash("sha256").update(archive).digest("hex"),
      "X-PenPal-Reassessment-History": claimReassessments === null ? "unavailable" : "included",
      ...headers, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${name}"`,
    } });
  } catch {
    return unavailable();
  }
}
