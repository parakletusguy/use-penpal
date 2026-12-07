import Link from "next/link";
import { AccountDeletionControl } from "@/components/account-deletion";
import { AccountDataExport } from "@/components/account-data-export";
import { PrivateFeedback, ProjectDeletion } from "@/components/privacy-requests";
import { AppHeader } from "@/components/shell";
import { readDeletionReceipts } from "@/lib/privacy-requests";
import { accountDeletionEnabled } from "@/lib/account-deletion";
import { requireSession } from "@/lib/supabase";

export const metadata = { title: "Data and privacy" };

async function listExportProjects({ client, id }: Awaited<ReturnType<typeof requireSession>>) {
  const projects: Array<{ id: string; title: string; lifecycle: string; created_at: string }> = [];
  const pageSize = 200;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await client.from("research_projects").select("id,title,lifecycle,created_at")
      .eq("owner_id", id).order("title").order("id").range(start, start + pageSize - 1);
    if (error) throw error;
    projects.push(...data);
    if (data.length < pageSize) return projects;
  }
}

export default async function PrivacySettings() {
  const session = await requireSession();
  const [projects, receipts] = await Promise.all([
    listExportProjects(session).catch(() => null),
    readDeletionReceipts(session).catch(() => null),
  ]);
  return <>
    <AppHeader email={session.email} />
    <main id="main-content" tabIndex={-1} className="dashboard form-stack usage-settings">
      <header className="page-heading heading-actions">
        <div><h1>Data and privacy</h1><p>Download your data, manage project deletion, or send feedback.</p></div>
        <Link className="button secondary" href="/app/settings">Plan and usage</Link>
      </header>
      <AccountDataExport projects={projects} />
      <ProjectDeletion projects={projects} initialReceipts={receipts} />
      {accountDeletionEnabled() && <AccountDeletionControl />}
      <PrivateFeedback />
    </main>
  </>;
}
