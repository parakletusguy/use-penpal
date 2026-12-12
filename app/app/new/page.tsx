import { randomUUID } from "node:crypto";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { ProjectForm } from "@/components/forms";
import { AppHeader } from "@/components/shell";
import { requireSession } from "@/lib/supabase";

export const metadata = { title: "Create a project" };

export default async function NewProject() {
  const { email } = await requireSession();
  return (
    <>
      <AppHeader email={email} />
      <main id="main-content" tabIndex={-1} className="setup-wrap">
        <Link href="/app" className="inline-link"><ArrowLeft size={17} aria-hidden="true" />Projects</Link>
        <ProjectForm id={randomUUID()} />
      </main>
    </>
  );
}
