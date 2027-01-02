import Link from "next/link";
import { Plus } from "lucide-react";
import { ProjectCards } from "@/components/project-cards";
import { AppHeader } from "@/components/shell";
import { benchmarkId } from "@/lib/benchmark-deployment";
import { projectFolders } from "@/lib/project-management";
import { listProjects } from "@/lib/repository";
import { requireSession } from "@/lib/supabase";

export const metadata = { title: "Your projects" };

export default async function Projects({ searchParams }: { searchParams: Promise<{ folder?: string | string[] }> }) {
  const [session, search] = await Promise.all([requireSession(), searchParams]);
  const folder = projectFolders.find((item) => item === search.folder) ?? "active";
  const projects = await listProjects(session, folder);
  return (
    <>
      <AppHeader email={session.email} />
      <main id="main-content" tabIndex={-1} className="dashboard">
        <header className="page-heading heading-actions">
          <div>
            <h1>Your projects</h1>
            {benchmarkId(process.env.VERCEL_URL) && session.email
              ? <p>Signed in as <strong><bdi>{session.email}</bdi></strong></p>
              : <p>Open a private project to find sources or continue writing.</p>}
          </div>
          <Link className="button primary" href="/app/new"><Plus size={18} aria-hidden="true" />New project</Link>
        </header>
        <ProjectCards key={folder} projects={projects} folder={folder} />
      </main>
    </>
  );
}
