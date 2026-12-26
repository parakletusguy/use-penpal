import Image from "next/image";
import Link from "next/link";
import { BookOpen, ClipboardList, LayoutDashboard, LockKeyhole, PenLine, Search, Table2 } from "lucide-react";
import { benchmarkId } from "@/lib/benchmark-deployment";
import { projectPath } from "@/lib/workflow";
import { SignOutForm } from "@/components/sign-out-form";

export type WorkspaceView = "overview" | "literature" | "write" | "profile" | "search" | "notes" | "methods" | "data" | "review";

function Brand() {
  return (
    <Link className="brand" href="/app" aria-label="PenPal projects">
      <Image src="/brand/penpal-mark.jpeg" width={149} height={153} alt="" loading="eager" unoptimized />
      <span>PenPal</span>
    </Link>
  );
}

export function AppHeader({ email, title, section }: { email?: string; title?: string; section?: string }) {
  const benchmark = benchmarkId(process.env.VERCEL_URL);
  return (
    <>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <header className="topbar">
        <Brand />
        <nav className="crumbs" aria-label="Current location">
          {title ? <><span>{title}</span><span className="crumb-section" aria-current="page">{section}</span></>
            : <span aria-current="page">Projects</span>}
        </nav>
        {email !== undefined && <SignOutForm email={email} />}
      </header>
      {benchmark && <p className="benchmark-label">Benchmark <strong>{benchmark}</strong></p>}
    </>
  );
}

const items = [
  { id: "overview", label: "Overview", Icon: LayoutDashboard },
  { id: "literature", label: "Literature", Icon: BookOpen },
  { id: "write", label: "Write", Icon: PenLine },
  { id: "methods", label: "Methods", Icon: ClipboardList },
  { id: "data", label: "Data", Icon: Table2 },
  { id: "search", label: "Search", Icon: Search },
] as const;

export function WorkspaceNav({ projectId, view }: { projectId: string; view: WorkspaceView }) {
  return (
    <nav className="workspace-nav" aria-label="Project workspace">
      <p className="nav-heading">Workspace</p>
      {items.map(({ id, label, Icon }) => (
        <Link key={id} href={projectPath(projectId, id === "overview" ? undefined : id)}
          aria-current={view === id ? "page" : (view === "profile" && id === "overview") || (view === "notes" && id === "search") || (view === "review" && id === "write")
            ? "location" : undefined}>
          <Icon size={20} aria-hidden="true" /><span>{label}</span>
        </Link>
      ))}
      <p className="nav-private"><LockKeyhole size={15} aria-hidden="true" />Private project</p>
    </nav>
  );
}
