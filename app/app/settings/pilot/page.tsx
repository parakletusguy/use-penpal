import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PilotParticipation, PilotTaskGuide } from "@/components/pilot-participation";
import { AppHeader } from "@/components/shell";
import { pilotEnabled, readPilotEnrollment } from "@/lib/pilot";
import type { PilotEnrollment, PilotProject } from "@/lib/pilot-consent";
import { readSourcePages } from "@/lib/repository";
import { getSession } from "@/lib/supabase";

export const metadata = { title: "TRCA pilot" };

async function ParticipantTasks({ session, cohort, since }: {
  session: NonNullable<Awaited<ReturnType<typeof getSession>>>;
  cohort: PilotEnrollment["cohort"];
  since: string;
}) {
  // A capped response must not turn several possible projects into a single shortcut.
  const projects = await readSourcePages<PilotProject>(undefined, row => row.id, (_, from, to) =>
    session.client.from("research_projects").select("id,title", { count: "exact" })
      .eq("owner_id", session.id).eq("lifecycle", "active").gte("created_at", since)
      .order("updated_at", { ascending: false }).order("id").range(from, to)
  ).catch(() => null);
  return <PilotTaskGuide cohort={cohort} projects={projects} />;
}

export default async function PilotSettings() {
  const session = await getSession();
  if (!session) redirect("/login?destination=pilot");
  const enrollment = await readPilotEnrollment(session.id).catch(() => undefined);
  const enabled = pilotEnabled();
  return <>
    <AppHeader email={session.email} />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading heading-actions">
        <div><h1>TRCA pilot</h1><p>Try the literature and citation workflow and share your experience.</p></div>
        <Link className="button secondary" href="/app/settings">Plan and usage</Link>
      </header>
      {enrollment ? <PilotParticipation key={session.id} ownerId={session.id} enrollment={enrollment} enabled={enabled}>
        {enabled && enrollment.status === "participating" && enrollment.consentedAt &&
          <Suspense fallback={<p role="status">Loading pilot tasks…</p>}>
            <ParticipantTasks session={session} cohort={enrollment.cohort} since={enrollment.consentedAt} />
          </Suspense>}
      </PilotParticipation>
        : <p className="notice" role="status">{enrollment === null
          ? <>Pilot participation is available by invitation. Check that you signed in with the invited email address.{" "}
            <Link href="/app">Your projects</Link></>
          : "Pilot settings are temporarily unavailable."}</p>}
    </main>
  </>;
}
