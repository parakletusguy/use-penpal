import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Bookmark, FileText, Search } from "lucide-react";
import { AppHeader, WorkspaceNav, type WorkspaceView } from "@/components/shell";
import { Literature } from "@/components/literature";
import { enabledModelTask } from "@/lib/account-usage";
import { Writing } from "@/components/writing";
import { SavedSections } from "@/components/saved-sections";
import { readRevision } from "@/lib/revisions";
import { requestedRecheck } from "@/lib/review-model";
import { ResearchProfileForm } from "@/components/research-profile";
import { ProjectNotes } from "@/components/project-notes";
import { ProjectSearchPanel } from "@/components/project-search-panel";
import { MethodsPlanEditor } from "@/components/methods-workspace";
import { readAnalysisRun } from "@/lib/analysis-run-store";
import { prepareResults } from "@/lib/analysis-writing";
import { DatasetWorkspace } from "@/components/dataset-workspace";
import { JournalMatching } from "@/components/journal-match";
import { ManuscriptReview } from "@/components/manuscript-review";
import { ResultsReview } from "@/components/results-review";
import { citationCatalog } from "@/lib/citations";
import { toAuditSource } from "@/lib/citation-audit";
import { readEvidencePassage } from "@/lib/evidence";
import { initialJournalKeywords, savedManuscriptAbstract } from "@/lib/journal-match";
import { readGuideSources } from "@/lib/manuscript-imports";
import { readMethodsWorkspace } from "@/lib/methods-revisions";
import { resolveMethodsQuotes } from "@/lib/methods-quotations";
import { getProject, getSavedSource, listSources } from "@/lib/repository";
import { outlineOf } from "@/lib/outline";
import { pendingProfileReviews, reviewLabels, stageLabels } from "@/lib/research-profile";
import { profileBaseline, readProfileRevision, readProfileReviews } from "@/lib/research-profiles";
import { requireSession } from "@/lib/supabase";
import { editableDraft, evidencePassageNumber, pathways, projectIdSchema, projectPath, sourcePath } from "@/lib/workflow";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    view?: string; source?: string; text?: string; passage?: string; section?: string; review?: string;
    dataset?: string; run?: string; resultPage?: string; result?: string;
    note?: string; notePage?: string; new?: string; paragraph?: string; reviewVersion?: string; recheck?: string; tab?: string;
  }>;
};

const workspaceViews = ["literature", "write", "profile", "search", "notes", "methods", "data", "review"] as const;
const workspaceSections: Record<WorkspaceView, string> = {
  overview: "Overview", literature: "Literature", write: "Write", profile: "Research profile",
  search: "Search", notes: "Project notes", methods: "Methods", data: "Data", review: "Manuscript review",
};

function workspaceView(value?: string): WorkspaceView {
  return workspaceViews.find((view) => view === value) ?? "overview";
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const search = await searchParams;
  const view = workspaceView(search.view);
  if (view === "review" && search.tab === "results") return { title: "Check reported results" };
  if (view === "review" && search.tab === "journals") return { title: "Journal match" };
  if (view === "literature" && projectIdSchema.safeParse(search.source).success) return { title: "Saved source" };
  if (view === "overview") return { title: "Project overview" };
  return { title: workspaceSections[view] };
}

export default async function Workspace({ params, searchParams }: Props) {
  const [{ id }, search, session] = await Promise.all([params, searchParams, requireSession()]);
  if (!projectIdSchema.safeParse(id).success) notFound();
  const view = workspaceView(search.view);
  const journalTab = view === "review" && search.tab === "journals";
  const showsProfile = view === "profile" || view === "write" || view === "overview" || journalTab;
  const [project, sources, savedProfile, reviews] = await Promise.all([
    getProject(session, id), view === "profile" || view === "search" || view === "data" || view === "review" ? Promise.resolve([]) : listSources(session, id),
    showsProfile ? readProfileRevision(session, id) : Promise.resolve(null),
    view === "search" || view === "notes" || view === "methods" || view === "data" || view === "review" ? Promise.resolve([]) : readProfileReviews(session, id),
  ]);
  if (!project) notFound();
  const resultsTab = view === "review" && search.tab === "results" && project.mode === "completed";
  const previous = view === "overview" && project.draft_version > 0
    ? await readRevision(session, project, project.draft_version - 1, { expandOutline: false }).catch(() => null) : null;
  const previousDocument = previous ? editableDraft(previous.document, project.pathway, project.mode) : null;
  const runId = projectIdSchema.safeParse(search.run);
  const dataset = projectIdSchema.safeParse(search.dataset);
  const wantsResults = view === "write" && project.mode === "completed" && search.run !== undefined;
  const results = wantsResults && runId.success && dataset.success
    ? await readAnalysisRun({ session, projectId: id, datasetId: dataset.data }, runId.data)
      .then(run => run && prepareResults(run, dataset.data)).catch(() => null)
    : null;
  const methods = view === "methods" ? await readMethodsWorkspace(session, project) : null;
  const methodsQuotes = methods ? await resolveMethodsQuotes(session, id, methods.revision?.plan.qualitative) : {};
  const profile = savedProfile ?? profileBaseline(project);
  const guides = view === "profile"
    ? await readGuideSources(session, id, (profile.profile.citedRules ?? []).map(({ sourceId }) => sourceId)) : [];
  const pending = pendingProfileReviews(reviews);
  const needsManuscript = showsProfile || resultsTab || view === "notes";
  const manuscript = needsManuscript ? editableDraft(project.draft, project.pathway, project.mode) : null;
  const outline = manuscript ? outlineOf(manuscript) : [];
  const journalContext = journalTab && manuscript ? { title: project.title, topic: profile.profile.topic, abstract: savedManuscriptAbstract(manuscript) } : null;
  const currentPathway = pathways.find((item) => item.id === project.pathway) ?? pathways[0];
  const sourceId = projectIdSchema.safeParse(search.source);
  const listed = sources.find((item) => item.id === search.source);
  const selected = listed ?? (view === "literature" && sourceId.success
    ? await getSavedSource(session, id, sourceId.data) ?? undefined : undefined);
  const text = projectIdSchema.safeParse(search.text);
  const passage = evidencePassageNumber.safeParse(search.passage);
  const initialPassage = view === "literature" && selected && search.passage !== undefined
    ? text.success && passage.success ? await readEvidencePassage(session, id, selected.id, text.data, passage.data) : null
    : undefined;
  const notePage = typeof search.notePage === "string" && /^\d{1,5}$/.test(search.notePage) ? Number(search.notePage) : 0;
  const requestedParagraph = typeof search.paragraph === "string" && /^[1-9]\d{0,2}$/.test(search.paragraph)
    && typeof search.reviewVersion === "string" && /^\d{1,10}$/.test(search.reviewVersion)
    ? { paragraph: Number(search.paragraph), version: Number(search.reviewVersion) } : undefined;

  return (
    <>
      <AppHeader email={session.email} title={project.title} section={workspaceSections[view]} />
      <div className="workspace">
        <WorkspaceNav projectId={id} view={view} />
        <main id="main-content" tabIndex={-1} className="workspace-main">
          {needsManuscript && !manuscript && <>
            {view === "write" && <header className="page-heading"><h1>Saved manuscript</h1></header>}
            <p className="notice warning" role="alert">
              This version of PenPal cannot edit revision {project.draft_version + 1}. Your saved manuscript is unchanged.{" "}
              <Link className="inline-link" href="/app/settings/privacy#data-export-title">Download a project copy in Data and privacy</Link>.
            </p>
          </>}
          {view === "literature" ? <>
            {pending.some(({ area }) => area === "citations") && <p className="notice warning profile-banner">
              Research profile changes flagged citations and claims for review.{" "}
              <Link className="inline-link" href={projectPath(id, "profile")}>Research profile</Link>
            </p>}
            <Literature key={[id, selected?.id, search.text, search.passage].join(":")} projectId={id}
              title={project.title} initialSources={selected && !listed ? [...sources, selected] : sources}
              initialSource={selected} initialPassage={initialPassage}
              meaningAvailable={await enabledModelTask("evidence-search")} synthesisAvailable={await enabledModelTask("synthesis")}
              matrixAvailable={await enabledModelTask("matrix-extraction")} />
          </>
            : view === "profile" ? <ResearchProfileForm key={id} projectId={id}
              initial={profile} initialReviews={reviews} initialGuides={guides} outline={outline} />
            : view === "write" ? manuscript && <Writing key={id} id={id} ownerId={session.id} title={project.title}
              document={manuscript} version={project.draft_version} initialCitationStyle={project.citation_style}
              profileTopic={profile.profile.topic} profileReviews={pending.filter(({ area }) => area !== "analysis").map(({ area }) => reviewLabels[area])}
              requestedSection={typeof search.section === "string" ? search.section.slice(0, 72) : undefined}
              requestedParagraph={requestedParagraph} recheck={requestedRecheck(search.recheck)}
              analysis={wantsResults ? results : undefined}
              completedStudy={project.mode === "completed"}
              requestedAudit={search.review === "citations"}
              requestedCitation={search.source === undefined ? undefined : sourceId.success && listed ? listed.id : null}
              suggestionsAvailable={await enabledModelTask("writing-suggestion")} claimsAvailable={await enabledModelTask("claim-check")}
              abstractSourceIds={sources.filter(({ abstract }) => Boolean(abstract?.trim())).map(({ id }) => id)}
              citationOptions={citationCatalog(sources)} auditSources={sources.map(toAuditSource)} />
            : view === "search" ? <ProjectSearchPanel key={id} projectId={id} />
            : view === "data" ? <DatasetWorkspace key={id} projectId={id} completedStudy={project.mode === "completed"} />
            : view === "review" ? <>
              <nav className="review-nav" aria-label="Manuscript review views">
                <Link className="button secondary" href={projectPath(id, "review")} aria-current={!journalTab && !resultsTab ? "page" : undefined}>Review findings</Link>
                {project.mode === "completed" && <Link className="button secondary" prefetch={false}
                  href={projectPath(id, "review") + "&tab=results"} aria-current={resultsTab ? "page" : undefined}>Check reported results</Link>}
                <Link className="button secondary" href={projectPath(id, "review") + "&tab=journals"} aria-current={journalTab ? "page" : undefined}>Journal match</Link>
              </nav>
              {(resultsTab || journalTab) && !manuscript ? null
                : resultsTab && manuscript ? <ResultsReview document={manuscript} projectId={id} version={project.draft_version}
                session={session} requested={search} />
                : journalContext ? <JournalMatching key={id + ":" + project.draft_version} projectId={id} title={project.title}
                version={project.draft_version} keywords={initialJournalKeywords(journalContext)} hasAbstract={Boolean(journalContext.abstract)} />
                : <ManuscriptReview key={id} projectId={id} projectTitle={project.title} />}
            </>
            : view === "methods" && methods ? <MethodsPlanEditor key={id} projectId={id}
              initial={methods} initialQuotes={methodsQuotes} sources={sources.map(({ id, title }) => ({ id, title }))} />
            : view === "notes" ? <ProjectNotes session={session} projectId={id} outline={outline}
              sources={sources} requestedNote={search.note} newNote={search.new === "1"} page={notePage} />
              : (
                <>
                  <header className="page-heading">
                    <h1>{project.title}</h1>
                    <p>{currentPathway.label} · {project.mode === "proposal" ? "Research proposal" : "Completed study"}</p>
                  </header>
                  {manuscript && <SavedSections projectId={id} document={manuscript}
                    version={project.draft_version} previous={previousDocument ?? undefined} />}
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
                          Open draft{manuscript && " · " + outline.filter(({ level }) => level === 1).length + " chapters"}
                        </Link></li>
                        <li><Link href={projectPath(id, "review")}>Review manuscript</Link></li>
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
