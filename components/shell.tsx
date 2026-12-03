import Image from "next/image";
import Link from "next/link";
import { BookOpen, LayoutDashboard, LockKeyhole, PenLine } from "lucide-react";
import { signOut } from "@/app/actions";
import { projectPath } from "@/lib/workflow";

export type WorkspaceView = "overview" | "literature" | "write";

function Brand({ stacked }: { stacked: boolean }) {
  return (
    <Link className={stacked ? "brand brand--stacked" : "brand"} href="/app" aria-label="PenPal projects">
      {stacked ? (
        <Image src="/brand/penpal-lockup.jpeg" width={229} height={223} alt="" loading="eager" unoptimized />
      ) : (
        <>
          <Image src="/brand/penpal-mark.jpeg" width={149} height={153} alt="" loading="eager" unoptimized />
          <span>PenPal</span>
        </>
      )}
    </Link>
  );
}

export function AppHeader({ email, title, section }: { email?: string; title?: string; section?: string }) {
  return (
    <header className="topbar">
      <Brand stacked={email === undefined} />
      <nav className="crumbs" aria-label="Current location">
        {title ? <><span>{title}</span><span className="crumb-section" aria-current="page">{section}</span></>
          : <span aria-current="page">Projects</span>}
      </nav>
      {email !== undefined && (
        <form className="account" action={signOut}>
          <span className="avatar" title={email} aria-hidden="true">{email.slice(0, 2).toUpperCase() || "PP"}</span>
          <button type="submit" className="text-button">Sign out</button>
        </form>
      )}
    </header>
  );
}

const items = [
  { id: "overview", label: "Overview", Icon: LayoutDashboard },
  { id: "literature", label: "Literature", Icon: BookOpen },
  { id: "write", label: "Write", Icon: PenLine },
] as const;

export function WorkspaceNav({ projectId, view }: { projectId: string; view: WorkspaceView }) {
  return (
    <nav className="workspace-nav" aria-label="Project workspace">
      <p className="nav-heading">Workspace</p>
      {items.map(({ id, label, Icon }) => (
        <Link key={id} href={projectPath(projectId, id === "overview" ? undefined : id)}
          aria-current={view === id ? "page" : undefined}>
          <Icon size={20} aria-hidden="true" /><span>{label}</span>
        </Link>
      ))}
      <p className="nav-private"><LockKeyhole size={15} aria-hidden="true" />Private project</p>
    </nav>
  );
}
