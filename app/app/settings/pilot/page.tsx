import Link from "next/link";
import { PilotParticipation } from "@/components/pilot-participation";
import { AppHeader } from "@/components/shell";
import { pilotEnabled, readPilotEnrollment } from "@/lib/pilot";
import { requireSession } from "@/lib/supabase";

export const metadata = { title: "TRCA pilot" };

export default async function PilotSettings() {
  const session = await requireSession();
  const enrollment = await readPilotEnrollment(session.id).catch(() => undefined);
  return <>
    <AppHeader email={session.email} />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading heading-actions">
        <div><h1>TRCA pilot</h1><p>Try the literature and citation workflow and share your experience.</p></div>
        <Link className="button secondary" href="/app/settings">Plan and usage</Link>
      </header>
      {enrollment ? <PilotParticipation enrollment={enrollment} enabled={pilotEnabled()} />
        : <p className="notice" role="status">{enrollment === null
          ? "Pilot participation is available by invitation." : "Pilot settings are temporarily unavailable."}</p>}
    </main>
  </>;
}
