import Link from "next/link";
import { ArrowRight, FolderOpen, Plus } from "lucide-react";
import { AppHeader } from "@/components/shell";
import { listProjects } from "@/lib/repository";
import { requireSession } from "@/lib/supabase";
import { pathways, projectPath } from "@/lib/workflow";

export default async function Projects() {
  const session = await requireSession();
  const projects = await listProjects(session);
  return (
    <>
      <AppHeader email={session.email} />
      <main className="dashboard">
        <header className="page-heading heading-actions">
          <div><h1>Your projects</h1><p>Open a private project to find sources or continue writing.</p></div>
          <Link className="button primary" href="/app/new"><Plus size={18} aria-hidden="true" />New project</Link>
        </header>
        {projects.length ? (
          <ul className="project-grid">
            {projects.map((project) => (
              <li key={project.id}>
                <Link className="panel project-card" href={projectPath(project.id)}>
                  <div className="tile-icon"><FolderOpen size={22} aria-hidden="true" /></div>
                  <h2>{project.title}</h2>
                  <p>{pathways.find(({ id }) => id === project.pathway)?.label}</p>
                  <span className="inline-link">Open project <ArrowRight size={16} aria-hidden="true" /></span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <section className="panel empty-panel"><FolderOpen size={29} aria-hidden="true" /><h2>No projects yet</h2><p>Create a project to start your research.</p></section>}
      </main>
    </>
  );
}
