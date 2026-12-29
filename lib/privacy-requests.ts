import "server-only";
import type { getSession } from "@/lib/supabase";
import { readRecordPages } from "./record-pages.ts";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type ExportProject = { id: string; title: string; lifecycle: string; created_at: string };

export type DeletionReceipt = {
  id: string;
  project_id: string;
  project_created_at: string;
  requested_at: string;
  completed_at: string | null;
  last_failed_at: string | null;
};

export function listExportProjects({ client, id }: Session) {
  return readRecordPages<ExportProject>(undefined, row => row.id, (_, from, to) =>
    client.from("research_projects").select("id,title,lifecycle,created_at", { count: "exact" })
      .eq("owner_id", id).order("title").order("id").range(from, to));
}

export function readDeletionReceipts({ client, id }: Session) {
  return readRecordPages<DeletionReceipt>(undefined, row => row.id, (_, from, to) =>
    client.from("research_project_deletion_requests")
      .select("id,project_id,project_created_at,requested_at,completed_at,last_failed_at", { count: "exact" })
      .eq("owner_id", id).order("requested_at", { ascending: false }).order("id").range(from, to));
}
