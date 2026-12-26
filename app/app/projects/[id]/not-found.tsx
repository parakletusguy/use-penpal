import Link from "next/link";
import { AppHeader } from "@/components/shell";
import { projectFolderPath } from "@/lib/project-management";

export default function ProjectNotFound() {
  return (
    <>
      <AppHeader />
      <main id="main-content" tabIndex={-1} className="dashboard">
        <section className="panel empty-panel">
          <h1>Project unavailable</h1>
          <p>We couldn’t open this link. Check the email in your account settings and look for the project in your folders.</p>
          <p>You can open archived projects directly. Restore a project from Trash before opening it.</p>
          <nav className="project-action-buttons" aria-label="Find your project">
            <Link className="button primary" href="/app">Your projects</Link>
            <Link className="button secondary" href={projectFolderPath("archived")}>Archived</Link>
            <Link className="button secondary" href={projectFolderPath("trashed")}>Trash</Link>
            <Link className="button secondary" href="/app/settings" prefetch={false}>Account settings</Link>
          </nav>
        </section>
      </main>
    </>
  );
}
