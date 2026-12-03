import "server-only";
import type { MatrixEdit, MatrixEntry } from "@/lib/matrix-fields";
import { writer, type getSession } from "@/lib/supabase";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
const table = "research_matrix_fields";
const columns = "source_id,field,status,detail,text_id,passage_no,version";

export async function readMatrix(session: Session, projectId: string) {
  const entries: MatrixEntry[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await session.client.from(table).select(columns)
      .eq("owner_id", session.id).eq("project_id", projectId)
      .order("source_id").order("field").range(offset, offset + pageSize - 1);
    if (error) throw error;
    entries.push(...data as MatrixEntry[]);
    if (data.length < pageSize) return entries;
  }
}

export async function saveMatrixField(session: Session, projectId: string, input: MatrixEdit) {
  const { sourceId, field, status, detail, passage, version } = input;
  const record = { status, detail, text_id: passage?.text_id ?? null, passage_no: passage?.passage_no ?? null, version: version + 1 };
  const columnsForOwner = { owner_id: session.id, project_id: projectId, source_id: sourceId, field };
  const target = writer().from(table);
  const mutation = version === 0
    ? target.insert({ ...columnsForOwner, ...record })
    : target.update(record).match({ ...columnsForOwner, version });
  const { data, error } = await mutation.select(columns).maybeSingle<MatrixEntry>();
  if (error?.code === "23505") return "changed" as const;
  if (error?.code === "23503") return "invalid-evidence" as const;
  if (error) throw error;
  return data ?? "changed";
}
