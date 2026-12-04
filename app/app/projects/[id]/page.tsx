import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Bookmark, FileText, Search } from "lucide-react";
import { AppHeader, WorkspaceNav, type WorkspaceView } from "@/components/shell";
import { Literature } from "@/components/literature";
import { Writing } from "@/components/writing";
import { ResearchProfileForm } from "@/components/research-profile";
import { formatCitationStyles } from "@/lib/citations";
import { toAuditSource } from "@/lib/citation-audit";
import { readEvidencePassage } from "@/lib/evidence";
import { readGuideSources } from "@/lib/manuscript-imports";
import { getProject, listSources } from "@/lib/repository";
import { outlineOf, withPathwayOutline } from "@/lib/outline";
import { pendingProfileReviews, reviewLabels, stageLabels } from "@/lib/research-profile";
import { profileBaseline, readProfileRevision, readProfileReviews } from "@/lib/research-profiles";
import { requireSession } from "@/lib/supabase";
import { evidencePassageNumber, pathways, projectIdSchema, projectPath, sourcePath } from "@/lib/workflow";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ view?: string; source?: string; text?: string; passage?: string; section?: string; review?: string }>;
};

export default async function Workspace({ params, searchParams }: Props) {
  const [{ id }, search, session] = await Promise.all([params, searchParams, requireSession()]);
  if (!projectIdSchema.safeParse(id).success) notFound();
  const view: WorkspaceView = search.view === "literature" || search.view === "write" || search.view === "profile" ? search.view : "overview";
  const [project, sources, savedProfile, reviews] = await Promise.all([
    getProject(session, id), view === "profile" ? Promise.resolve([]) : listSources(session, id),
    view === "literature" ? Promise.resolve(null) : readProfileRevision(session, id),
    readProfileReviews(session, id),
  ]);
  if (!project) notFound();
  const profile = savedProfile ?? profileBaseline(project);
  const guides = view === "profile"
    ? await readGuideSources(session, id, (profile.profile.citedRules ?? []).map(({ sourceId }) => sourceId)) : [];
  const pending = pendingProfileReviews(reviews);
  const manuscript = view === "literature" ? null : withPathwayOutline(project.draft, project.pathway, project.mode);
  const currentPathway = pathways.find((item) => item.id === project.pathway) ?? pathways[0];
  const selected = sources.find((item) => item.id === search.source);
  const text = projectIdSchema.safeParse(search.text);
  const passage = evidencePassageNumber.safeParse(search.passage);
  const initialPassage = view === "literature" && selected && search.passage !== undefined
    ? text.success && passage.success ? await readEvidencePassage(session, id, selected.id, text.data, passage.data) : null
    : undefined;

  return (
    <>
      <AppHeader email={session.email} title={project.title}
        section={{ overview: "Overview", literature: "Literature", write: "Write", profile: "Research profile" }[view]} />
      <div className="workspace">
        <WorkspaceNav projectId={id} view={view} />
        <main className="workspace-main">
          {view === "literature" ? <>
            {pending.some(({ area }) => area === "citations") && <p className="notice warning profile-banner">
              Research profile changes flagged citations and claims for review.{" "}
              <Link className="inline-link" href={projectPath(id, "profile")}>Research profile</Link>
            </p>}
            <Literature key={[id, selected?.id, search.text, search.passage].join(":")} projectId={id}
              title={project.title} initialSources={sources} initialSource={selected} initialPassage={initialPassage}
              meaningAvailable={Boolean(process.env.OPENAI_API_KEY)} />
          </>
            : view === "profile" && manuscript ? <ResearchProfileForm key={id} projectId={id}
              initial={profile} initialReviews={reviews} initialGuides={guides} outline={outlineOf(manuscript)} />
            : view === "write" && manuscript ? <Writing key={id} id={id} ownerId={session.id} title={project.title}
              document={manuscript} version={project.draft_version} initialCitationStyle={project.citation_style}
              profileTopic={profile.profile.topic} profileReviews={pending.filter(({ area }) => area !== "analysis").map(({ area }) => reviewLabels[area])}
              requestedSection={typeof search.section === "string" ? search.section.slice(0, 72) : undefined}
              requestedAudit={search.review === "citations"}
              citationOptions={formatCitationStyles(sources)} auditSources={sources.map(toAuditSource)} />
              : (
                <>
                  <header className="page-heading">
                    <h1>{project.title}</h1>
                    <p>{currentPathway.label} · {project.mode === "proposal" ? "Research proposal" : "Completed study"}</p>
                  </header>
                  <article className="panel first-task">
                    <span className="tile-icon"><Search size={24} aria-hidden="true" /></span>
                    <h2>Find sources for your {project.mode === "proposal" ? "proposal" : "study"}</h2>
                    <p>Search scholarly records and save references you can trace back to a source.</p>
                    <Link className="button primary" href={projectPath(id, "literature")}>Find sources with Etta<ArrowRight size={18} aria-hidden="true" /></Link>
                  </article>
                  <div className="overview-grid">
                    <section className="panel overview-card">
                      <h2>Research profile</h2>
                      <p>Study data stage · {stageLabels[profile.profile.dataStage]}</p>
                      {pending.length > 0 && <p className="badge warning">{pending.length} {pending.length === 1 ? "area needs" : "areas need"} review</p>}
                      <p><Link className="inline-link" href={projectPath(id, "profile")}>Open research profile</Link></p>
                    </section>
                    <section className="panel overview-card">
                      <h2>Saved sources</h2>
                      {sources.length ? <ul>{sources.slice(0, 4).map((source) => (
                        <li key={source.id}><Bookmark size={17} aria-hidden="true" /><Link href={sourcePath(id, source.id)}>{source.title}</Link></li>
                      ))}</ul> : <p>Your source library is empty.</p>}
                    </section>
                    <section className="panel overview-card">
                      <h2>Project outline</h2>
                      <ul>
                        <li><FileText size={17} aria-hidden="true" /><Link href={projectPath(id, "write")}>
                          Open draft{manuscript && " · " + outlineOf(manuscript).filter(({ level }) => level === 1).length + " chapters"}
                        </Link></li>
                      </ul>
                    </section>
                  </div>
                </>
              )}
        </main>
      </div>
    </>
  );
}
