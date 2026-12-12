import { NextResponse } from "next/server";
import { discoveryJobResponse, getDiscoveryJob } from "@/lib/discovery-jobs";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params;
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Sign in again to continue." }, { status: 401, headers });
    const job = projectIdSchema.safeParse(id).success ? await getDiscoveryJob(session, id) : null;
    if (!job) return NextResponse.json({ error: "Search not found." }, { status: 404, headers });
    return NextResponse.json({ job: discoveryJobResponse(job) }, { headers });
  } catch {
    return NextResponse.json({ error: "We couldn’t check this search. Try again." }, { status: 503, headers });
  }
}
