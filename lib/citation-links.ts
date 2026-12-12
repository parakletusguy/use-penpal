import "server-only";
import { citationCounts, type DoiCheck } from "@/lib/citation-audit";
import { reserveDiscoveryAttempt } from "@/lib/discovery-search";
import { checkDoiLink } from "@/lib/doi-link-provider";
import { normalizeDoi } from "@/lib/providers";
import { listSources } from "@/lib/repository";
import { writer, type getSession } from "@/lib/supabase";
import type { Draft } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
export const doiCheckBatchSize = 8;

export async function readDoiChecks(session: Session, projectId: string) {
  const { data, error } = await session.client.from("research_source_link_checks")
    .select("source_id,doi,status,checked_at").eq("project_id", projectId).eq("owner_id", session.id);
  if (error) throw error;
  return data as DoiCheck[];
}

export async function refreshDoiChecks(session: Session, projectId: string, draft: Draft, signal: AbortSignal) {
  const cited = citationCounts(draft);
  const [sources, previousChecks] = await Promise.all([listSources(session, projectId), readDoiChecks(session, projectId)]);
  const lastChecked = new Map(previousChecks.map((check) => [check.source_id, check.checked_at]));
  const targets = sources.flatMap((source) => {
    const doi = normalizeDoi(source.doi);
    return cited.has(source.id) && doi ? [{ id: source.id, doi }] : [];
  }).sort((a, b) => (lastChecked.get(a.id) ?? "").localeCompare(lastChecked.get(b.id) ?? ""));
  const checks: DoiCheck[] = [];
  let unavailable = 0;
  let limited = 0;
  await Promise.all(targets.slice(0, doiCheckBatchSize).map(async (target) => {
    if (signal.aborted) return;
    if (!await reserveDiscoveryAttempt(session.id)) { limited++; return; }
    if (signal.aborted) return;
    const status = await checkDoiLink(target.doi, signal);
    if (status === "unavailable") unavailable++;
    else checks.push({ source_id: target.id, doi: target.doi, status, checked_at: new Date().toISOString() });
  }));
  signal.throwIfAborted();
  if (checks.length) {
    const { error } = await writer().rpc("record_research_source_link_checks", {
      p_project_id: projectId, p_owner_id: session.id, p_checks: checks,
    });
    if (error) throw error;
  }
  return { checks: await readDoiChecks(session, projectId), checked: checks.length, unavailable,
    skipped: Math.max(0, targets.length - doiCheckBatchSize) + limited };
}
