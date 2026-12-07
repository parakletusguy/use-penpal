import "server-only";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { datasetParserVersion, inspectDataset, originalDatasetSettings, type DatasetContent, type DatasetEditInput,
  type DatasetFormat, type DatasetRevision, type DatasetColumnSetting, type DatasetSummary, type DatasetView } from "@/lib/dataset";
import { writer, type getSession } from "@/lib/supabase";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type StoredDataset = DatasetSummary & { content: DatasetContent };
type StoredRevision = DatasetRevision & { settings: DatasetColumnSetting[] };
type Scope = { session: Session; projectId: string; datasetId: string };
type SaveResult = { status: "saved"; version: number } | { status: "invalid" | "not-found" | "conflict" };
const table = "research_datasets";
const revisions = "research_dataset_revisions";
const fields = "id,file_name,format,sheet_name,sha256,size_bytes,row_count,column_count,parser_version,created_at";
const versionFields = "version,created_at,restored_from";

export function datasetFilename(header: string | null): { name: string; format: DatasetFormat } | null {
  if (!header || header.length > 2400) return null;
  try {
    const name = decodeURIComponent(header).trim();
    const format = name.toLowerCase().split(".").at(-1);
    return name.length <= 180 && name.lastIndexOf(".") > 0 && name.isWellFormed() && !/[\/\\\p{Cc}]/u.test(name)
      && (format === "csv" || format === "xlsx") ? { name, format } : null;
  } catch { return null; }
}

export async function listDatasets(session: Session, projectId: string, offset = 0) {
  const pageSize = 20;
  const { data, error } = await session.client.from(table).select(fields).eq("project_id", projectId).eq("owner_id", session.id)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).range(offset, offset + pageSize);
  if (error) throw error;
  return { datasets: data.slice(0, pageSize) as DatasetSummary[], next: data.length > pageSize ? offset + pageSize : null };
}

export async function storeDataset(session: Session, projectId: string, file: { name: string; format: DatasetFormat },
  bytes: Buffer, sheet: string | null, content: DatasetContent) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const { data, error } = await writer().from(table).insert({
    project_id: projectId, owner_id: session.id, file_name: file.name, format: file.format, sheet_name: sheet,
    sha256, size_bytes: bytes.length, original: "\\x" + bytes.toString("hex"), content,
    row_count: content.rows.length, column_count: content.columns.length, parser_version: datasetParserVersion,
  }).select(fields).single<DatasetSummary>();
  if (error?.code === "23505") {
    const same = session.client.from(table).select(fields).eq("project_id", projectId).eq("owner_id", session.id).eq("sha256", sha256);
    const existing = await (sheet === null ? same.is("sheet_name", null) : same.eq("sheet_name", sheet)).maybeSingle<DatasetSummary>();
    if (existing.error) throw existing.error;
    return existing.data;
  }
  if (error) throw error;
  return data;
}

async function readDataset({ session, projectId, datasetId }: Scope) {
  const { data, error } = await session.client.from(table).select(fields + ",content").eq("project_id", projectId)
    .eq("owner_id", session.id).eq("id", datasetId).maybeSingle<StoredDataset>();
  if (error) throw error;
  return data;
}

async function readRevision({ session, projectId, datasetId }: Scope, version: number) {
  const { data, error } = await session.client.from(revisions).select(versionFields + ",settings").eq("project_id", projectId)
    .eq("owner_id", session.id).eq("dataset_id", datasetId).eq("version", version).maybeSingle<StoredRevision>();
  if (error) throw error;
  return data;
}

async function listVersions({ session, projectId, datasetId }: Scope) {
  const { data, error } = await session.client.from(revisions).select(versionFields).eq("project_id", projectId)
    .eq("owner_id", session.id).eq("dataset_id", datasetId).order("version", { ascending: false }).limit(30);
  if (error) throw error;
  return data as DatasetRevision[];
}

export async function readDatasetForAnalysis(scope: Scope, version: number) {
  const [record, saved] = await Promise.all([readDataset(scope), version === 0 ? null : readRevision(scope, version)]);
  if (!record || (version > 0 && !saved)) return null;
  const { content, ...dataset } = record;
  return { dataset, content, settings: saved?.settings ?? originalDatasetSettings(content) };
}

export async function readDatasetView(scope: Scope, version?: number, previewSettings?: DatasetColumnSetting[]): Promise<DatasetView | null> {
  const [record, history] = await Promise.all([readDataset(scope), listVersions(scope)]);
  if (!record) return null;
  const { content, ...dataset } = record;
  const latestVersion = history[0]?.version ?? 0;
  const revision = version ?? latestVersion;
  const saved = revision === 0 ? null : await readRevision(scope, revision);
  if (revision && !saved) return null;
  const settings = previewSettings ?? saved?.settings ?? originalDatasetSettings(content);
  if (settings.length !== content.columns.length) return null;
  return { dataset, revision, latestVersion, history, settings, ...inspectDataset(content, settings) };
}

export async function saveDatasetRevision(scope: Scope, input: DatasetEditInput): Promise<SaveResult> {
  const record = await readDataset(scope);
  if (!record) return { status: "not-found" };
  if (input.settings.length !== record.column_count) return { status: "invalid" };
  if (input.restoredFrom !== null) {
    const settings = input.restoredFrom === 0 ? originalDatasetSettings(record.content)
      : (await readRevision(scope, input.restoredFrom))?.settings;
    if (!isDeepStrictEqual(input.settings, settings)) return { status: "invalid" };
  }
  const { data, error } = await writer().rpc("save_research_dataset_revision", {
    p_owner_id: scope.session.id, p_project_id: scope.projectId, p_dataset_id: scope.datasetId,
    p_version: input.version, p_operation_id: input.operationId, p_settings: input.settings, p_restored_from: input.restoredFrom,
  });
  if (error) throw error;
  return data as SaveResult;
}

export async function originalDataset({ session, projectId, datasetId }: Scope) {
  const { data, error } = await writer().from(table).select("file_name,size_bytes,original").eq("project_id", projectId)
    .eq("owner_id", session.id).eq("id", datasetId).maybeSingle<Pick<DatasetSummary, "file_name" | "size_bytes"> & { original: string }>();
  if (error) throw error;
  if (!data) return null;
  if (!data.original.startsWith("\\x") || data.original.length !== data.size_bytes * 2 + 2) throw new Error("Invalid original dataset.");
  return { name: data.file_name, bytes: new Uint8Array(Buffer.from(data.original.slice(2), "hex")) };
}
