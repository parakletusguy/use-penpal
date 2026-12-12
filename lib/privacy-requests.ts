import "server-only";
import { getSession } from "@/lib/supabase";

export type DeletionReceipt = {
  id: string;
  project_id: string;
  project_created_at: string;
  requested_at: string;
  completed_at: string | null;
  last_failed_at: string | null;
};

export async function readDeletionReceipts(session: NonNullable<Awaited<ReturnType<typeof getSession>>>) {
  const receipts: DeletionReceipt[] = [];
  const pageSize = 200;
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await session.client.from("research_project_deletion_requests")
      .select("id,project_id,project_created_at,requested_at,completed_at,last_failed_at")
      .eq("owner_id", session.id).order("requested_at", { ascending: false }).order("id").range(start, start + pageSize - 1);
    if (error) throw error;
    receipts.push(...data);
    if (data.length < pageSize) return receipts;
  }
}
