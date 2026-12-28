import "server-only";
import { createHash } from "node:crypto";
import { getSession, writer } from "@/lib/supabase";
import type { DiscoveryRecord, DuplicateReview, ManualSourceInput, Project,
  ReferenceRecord, SavedSource, SourceSaveResponse, Verification } from "@/lib/workflow";
import { consentVersion } from "@/lib/workflow";
import type { ProfileReview, ResearchProfile, ReviewArea } from "@/lib/research-profile";
import { getWork, resolveDoi, verifyWork, type VerificationResult } from "@/lib/providers";
import { reserveDiscoveryAttempt } from "@/lib/discovery-search";
import type { PublicationStatus } from "@/lib/publication-status";
import { startManuscript, type OutlineTemplate } from "@/lib/outline";
import type { ProjectFolder, ProjectManagementInput, ProjectSummary } from "@/lib/project-management";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
const summaries = "id,title,pathway,mode,updated_at";
const managedSummaries = `${summaries},lifecycle,management_version` as const;
const columns = summaries + ",draft,draft_version,citation_style";

export type DashboardProject = ProjectSummary & {
  activity?: { version: number; savedAt: string | null; pending: ReviewArea[] };
};
type ProjectActivityRow = ProjectSummary & {
  draft_version: number;
  research_project_revisions: { version: number; created_at: string }[];
  research_profile_reviews: Pick<ProfileReview, "area" | "changed_version" | "reviewed_version">[];
};

export async function listProjects(session: Session, folder: ProjectFolder = "active"): Promise<DashboardProject[]> {
  if (folder === "active") {
    // One owner-scoped query. Embed only the latest save and the three possible profile flags.
    const { data, error } = await session.client.from("research_projects")
      .select(`${managedSummaries},draft_version,research_project_revisions(version,created_at),research_profile_reviews(area,changed_version,reviewed_version)`)
      .eq("owner_id", session.id).eq("lifecycle", folder)
      .order("updated_at", { ascending: false }).order("id")
      .order("version", { referencedTable: "research_project_revisions", ascending: false })
      .limit(1, { referencedTable: "research_project_revisions" });
    if (!error && data) {
      return (data as unknown as ProjectActivityRow[]).map(({
        draft_version: version, research_project_revisions: revisions, research_profile_reviews: reviews, ...project
      }) => {
        if (!Array.isArray(revisions) || !Array.isArray(reviews)) return project;
        // A rename or restore can change updated_at without saving the manuscript.
        const last = revisions[0];
        const savedAt = last?.version === version && Number.isFinite(Date.parse(last.created_at)) ? last.created_at : null;
        const pending = reviews.filter(row => row.reviewed_version !== row.changed_version).map(row => row.area);
        return { ...project, activity: { version, savedAt, pending } };
      });
    }
  }
  // Keep projects accessible if the deployment cannot load the embedded activity.
  const { data, error } = await session.client.from("research_projects")
    .select(managedSummaries).eq("owner_id", session.id).eq("lifecycle", folder)
    .order("updated_at", { ascending: false }).order("id");
  if (error) throw error;
  return data as ProjectSummary[];
}

export async function getProject(session: Session, id: string) {
  const { data, error } = await session.client.from("research_projects")
    .select(columns).eq("owner_id", session.id).eq("id", id).neq("lifecycle", "trashed").maybeSingle();
  if (error) throw error;
  return data as Project | null;
}

export async function ownsProject(session: Session, id: string) {
  const { data, error } = await session.client.from("research_projects")
    .select("id").eq("owner_id", session.id).eq("id", id).neq("lifecycle", "trashed").maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export async function createProject(session: Session, input: Pick<Project, "id" | "title" | "pathway" | "mode" | "citation_style">,
  template?: OutlineTemplate, profile?: ResearchProfile) {
  const draft = startManuscript(input.pathway, input.mode, template);
  const client = writer();
  const { error } = profile
    ? await client.rpc("create_research_project_with_profile", {
      p_owner_id: session.id, p_project_id: input.id, p_title: input.title, p_pathway: input.pathway,
      p_mode: input.mode, p_style: input.citation_style, p_consent_version: consentVersion, p_draft: draft, p_profile: profile,
    })
    : await client.from("research_projects").insert({ ...input, owner_id: session.id, consent_version: consentVersion, draft });
  if (error?.code === "23505" && await ownsProject(session, input.id)) return;
  if (error) throw error;
}

type ManagementResult = { status: "saved"; id: string } | { status: "invalid" | "conflict" | "not-found" };

export async function manageProject(session: Session, id: string, input: ProjectManagementInput) {
  const scope = { p_owner_id: session.id, p_project_id: id, p_version: input.version };
  const client = writer();
  const { data, error } = await (input.action === "duplicate"
    ? client.rpc("duplicate_research_project", { ...scope, p_copy_id: input.operationId, p_title: input.title })
    : client.rpc("manage_research_project", { ...scope, p_operation_id: input.operationId,
      p_action: input.action, p_title: input.action === "rename" ? input.title : null }));
  if (error) throw error;
  return data as ManagementResult;
}

type SourceRow = {
  id: string;
  record: DiscoveryRecord;
  verification: Verification;
  reference: ReferenceRecord | null;
  verified_at: string | null;
  publication_status: PublicationStatus | null;
};

const sourceColumns = "id,record,verification,reference,verified_at,publication_status";

function toSource(row: SourceRow): SavedSource {
  return { ...row.record, id: row.id, verification: row.verification,
    reference: row.reference, verifiedAt: row.verified_at, publicationStatus: row.publication_status ?? undefined };
}

// The editor needs the whole library. Saved revisions need only their cited IDs.
// A PostgREST cap can be smaller than either requested range. Advance by the
// rows actually returned and never present a truncated page as a complete audit.
export async function readSourcePages<Row>(ids: string[] | undefined, idOf: (row: Row) => string,
  page: (batch: string[] | undefined, from: number, to: number) =>
    PromiseLike<{ data: Row[] | null; count: number | null; error: unknown }>,
  maximum = Infinity) {
  const rows: Row[] = [];
  const seen = new Set<string>();
  const unique = ids && [...new Set(ids)];
  // Keep the IN filter short enough for a request URL.
  const batchSize = 80;
  for (let start = 0; start < (unique?.length ?? 1); start += batchSize) {
    const batch = unique?.slice(start, start + batchSize);
    // Claim reviews intentionally read one extra row to detect a bounded review.
    const remaining = maximum - rows.length;
    if (remaining <= 0) break;
    let offset = 0;
    let total: number | undefined;
    do {
      const end = Math.min(offset + (batch?.length ?? 250), remaining);
      const { data, count, error } = await page(batch, offset, end - 1);
      if (error) throw error;
      if (!data || offset + data.length > end || count === null || !Number.isSafeInteger(count) || count < offset + data.length ||
          (total !== undefined && total !== count) || (!data.length && offset < count)) {
        throw new Error("Incomplete source list. Reload the project to try again.");
      }
      total = count;
      for (const row of data) {
        const id = idOf(row);
        if (seen.has(id) || (batch && !batch.includes(id))) throw new Error("Source list changed during reading.");
        seen.add(id);
        rows.push(row);
      }
      offset += data.length;
    } while (offset < Math.min(total, remaining));
  }
  return rows;
}

async function sourceRows(session: Session, projectId: string, ids?: string[]) {
  return readSourcePages<SourceRow>(ids, row => row.id, (batch, from, to) => {
    const query = session.client.from("research_sources").select(sourceColumns, { count: "exact" })
      .eq("owner_id", session.id).eq("project_id", projectId);
    const filtered = batch ? query.in("id", batch) : query.order("created_at", { ascending: false });
    return filtered.order("id").range(from, to);
  });
}

export async function listSources(session: Session, projectId: string) {
  return (await sourceRows(session, projectId)).map(toSource);
}

export async function listCitedSources(session: Session, projectId: string, ids: string[]) {
  const sources = (await sourceRows(session, projectId, ids)).map(toSource);
  return sources.sort((left, right) => left.id.localeCompare(right.id));
}

async function lookupSource(session: Session, projectId: string, field: "id" | "provider_work_id" | "source_key", value: string) {
  const { data, error } = await session.client.from("research_sources").select(sourceColumns)
    .eq("owner_id", session.id).eq("project_id", projectId).eq(field, value).maybeSingle();
  if (error) throw error;
  return data ? toSource(data as SourceRow) : null;
}

export function getSavedSource(session: Session, projectId: string, sourceId: string) {
  return lookupSource(session, projectId, "id", sourceId);
}

export async function recordPublicationStatus(session: Session, projectId: string, source: SavedSource, status: PublicationStatus) {
  if (!status.crossref && !status.openAlex) return source.publicationStatus;
  const { data, error } = await writer().rpc("record_research_source_publication_status", {
    p_owner_id: session.id, p_project_id: projectId, p_source_id: source.id,
    p_doi: source.doi, p_work_id: source.workId, p_status: status,
  });
  if (error) throw error;
  return (data ?? undefined) as PublicationStatus | undefined;
}

function hashSourceKey(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function sourceKey(record: DiscoveryRecord) {
  if (record.provider === "manual") {
    const entry = [record.title, record.authors, record.manualType, record.year, record.publication, record.url];
    return hashSourceKey("manual:" + JSON.stringify(entry));
  }
  return hashSourceKey(record.doi ? "doi:" + record.doi : "openalex:" + record.workId);
}

async function storeSource(session: Session, projectId: string, record: DiscoveryRecord,
  result: VerificationResult, duplicate: SavedSource | null, reviewedIds: string[] = []): Promise<SourceSaveResponse | "conflict" | null> {
  const key = sourceKey(record);
  const { publicationStatus, ...sourceRecord } = record;
  const checks = { ...publicationStatus, ...result.publicationStatus };
  async function savedWithStatus(source: SavedSource) {
    if (source.doi !== record.doi || source.workId !== record.workId) return { source };
    const savedStatus = await recordPublicationStatus(session, projectId, source, checks);
    return { source: { ...source, publicationStatus: savedStatus } };
  }
  async function recoverConcurrentSave() {
    const matchingWork = record.workId ? await lookupSource(session, projectId, "provider_work_id", record.workId) : null;
    if (matchingWork?.doi && record.doi && matchingWork.doi !== record.doi) return "conflict" as const;
    const existing = await lookupSource(session, projectId, "source_key", key) ?? (!record.doi ? matchingWork : null);
    return existing ? { source: existing } : null;
  }
  const change = {
    verification: result.status,
    reference: result.reference,
    verified_at: result.status === "verified" ? new Date().toISOString() : null,
  };

  if (duplicate) {
    const upgrade = (!duplicate.workId && record.workId !== null) || (!duplicate.doi && record.doi !== null);
    const update = writer().from("research_sources").update(upgrade
      ? { ...change, record: sourceRecord, provider_work_id: record.workId, source_key: key }
      : change)
      .eq("owner_id", session.id).eq("project_id", projectId).eq("id", duplicate.id)
      .eq("source_key", sourceKey(duplicate)).eq("verification", duplicate.verification);
    const { data, error } = await (duplicate.workId
      ? update.eq("provider_work_id", duplicate.workId)
      : update.is("provider_work_id", null)).select(sourceColumns).maybeSingle();
    if (error?.code === "23505") return recoverConcurrentSave();
    if (error) throw error;
    const source = data ? toSource(data as SourceRow) : await lookupSource(session, projectId, "source_key", key);
    return source ? savedWithStatus(source) : null;
  }

  type SaveResult = { source: SourceRow } | { candidates: DuplicateReview["candidates"] };
  const { data, error } = await writer().rpc("save_research_source", {
    p_owner_id: session.id, p_project_id: projectId, p_source_key: key, p_record: sourceRecord,
    p_verification: result.status, p_reference: result.reference, p_reviewed_ids: reviewedIds,
  });
  if (error?.code === "23505") return recoverConcurrentSave();
  if (error) throw error;
  const saved = data as SaveResult | null;
  if (!saved) return null;
  if ("source" in saved) return savedWithStatus(toSource(saved.source));
  const { title, authors, year, publication, doi } = record;
  return { duplicateReview: { incoming: { title, authors, year, publication, doi }, candidates: saved.candidates } };
}

export async function saveSource(session: Session, projectId: string, workId: string, signal: AbortSignal, reviewedIds?: string[]) {
  const existing = await lookupSource(session, projectId, "provider_work_id", workId);
  if (existing && existing.verification !== "unavailable") return { source: existing };
  const record = existing ?? await getWork(workId, signal);
  if (!record) return null;
  const duplicate = existing ?? await lookupSource(session, projectId, "source_key", sourceKey(record));
  if (duplicate?.workId && duplicate.verification !== "unavailable") return { source: duplicate };
  const canonical = duplicate?.workId ? duplicate : record;
  return storeSource(session, projectId, canonical, await verifyWork(canonical, signal), duplicate, reviewedIds);
}

export async function saveDoiSource(session: Session, projectId: string, doi: string, signal: AbortSignal, reviewedIds?: string[]) {
  const existing = await lookupSource(session, projectId, "source_key", hashSourceKey("doi:" + doi));
  if (existing?.workId && existing.verification !== "unavailable") return { source: existing };
  if (!await reserveDiscoveryAttempt(session.id)) return "quota" as const;
  signal.throwIfAborted();
  const resolved = await resolveDoi(doi, signal);
  signal.throwIfAborted();
  if (!resolved) return existing ? { source: existing } : null;
  const { record, verification } = resolved;
  if (existing?.workId && !record.workId) return { source: existing };
  const matchingWork = record.workId && record.workId !== existing?.workId
    ? await lookupSource(session, projectId, "provider_work_id", record.workId)
    : null;
  if (matchingWork?.doi && matchingWork.doi !== doi) return "conflict" as const;
  // A previously saved OpenAlex record can be missing its DOI.
  const duplicate = existing ?? matchingWork;
  return storeSource(session, projectId, record, verification, duplicate, reviewedIds);
}

export async function saveManualSource(session: Session, projectId: string, input: ManualSourceInput) {
  const { title, authors, manualType, year, publication, url, keepSeparateFrom } = input;
  return storeSource(session, projectId, {
    title, authors, manualType, year, publication, url,
    provider: "manual", workId: null, doi: null, abstract: null, retrievedAt: new Date().toISOString(),
  }, { status: "unresolved", reference: null }, null, keepSeparateFrom);
}
