import "server-only";
import { createHash } from "node:crypto";
import { extractManuscript, matchesManuscriptFormat } from "@/lib/manuscript-extraction";
import { appendImportedSections, ethicsFilePurpose, guidePurposes, manuscriptFormats, manuscriptMaxBytes, type ArchiveKind, type FilePurpose, type GuideSource,
  type ImportTarget, type ManuscriptFormat, type ManuscriptImport, type ManuscriptImportSummary } from "@/lib/manuscript-import";
import { readRevision, type CommitResult } from "@/lib/revisions";
import { writer, type getSession } from "@/lib/supabase";
import { uploadScanFailure } from "@/lib/upload-scan";
import { editableDraft, type Project } from "@/lib/workflow";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
const metadata = "id,file_name,format,size_bytes,state,notices,created_at,purpose";
const detail = metadata + ",sections";
const pageSize = 20;
const archivePurposes: Record<ArchiveKind, readonly FilePurpose[]> = {
  manuscript: ["manuscript"], guidance: guidePurposes, ethics: [ethicsFilePurpose],
};

export function manuscriptFileName(header: string | null) {
  if (!header || header.length > 2400) return null;
  try {
    const name = decodeURIComponent(header).trim();
    const format = manuscriptFormats.find((kind) => name.toLowerCase().endsWith("." + kind));
    return format && name.length <= 180 && !/[\/\\\p{Cc}]/u.test(name) ? { name, format } : null;
  } catch {
    return null;
  }
}

export async function listManuscriptImports(session: Session, projectId: string, offset: number, kind: ArchiveKind = "manuscript") {
  const { data, error } = await session.client.from("research_manuscript_imports").select(metadata)
    .eq("project_id", projectId).eq("owner_id", session.id)
    .in("purpose", archivePurposes[kind]).order("created_at", { ascending: false })
    .order("id", { ascending: false }).range(offset, offset + pageSize);
  if (error) throw error;
  const imports = data as ManuscriptImportSummary[];
  return { imports: imports.slice(0, pageSize), next: imports.length > pageSize ? offset + pageSize : null };
}

async function findImport(session: Session, projectId: string, field: "id" | "sha256", value: string, purpose?: FilePurpose) {
  const query = session.client.from("research_manuscript_imports").select(detail)
    .eq("project_id", projectId).eq("owner_id", session.id).eq(field, value);
  const { data, error } = await (purpose ? query.eq("purpose", purpose) : query).maybeSingle();
  if (error) throw error;
  return data as ManuscriptImport | null;
}

export function readManuscriptImport(session: Session, projectId: string, importId: string) {
  return findImport(session, projectId, "id", importId);
}

export async function readGuideSources(session: Session, projectId: string, ids: string[]) {
  if (!ids.length) return [];
  const { data, error } = await session.client.from("research_manuscript_imports").select("id,file_name,purpose")
    .eq("project_id", projectId).eq("owner_id", session.id).in("purpose", guidePurposes).in("id", [...new Set(ids)]);
  if (error) throw error;
  return data as GuideSource[];
}

export async function storeManuscriptImport(session: Session, projectId: string,
  file: { name: string; format: ManuscriptFormat }, bytes: Buffer, purpose: FilePurpose = "manuscript") {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const existing = await findImport(session, projectId, "sha256", sha256, purpose);
  if (existing) return existing;
  const extraction = purpose === ethicsFilePurpose ? { state: "archived", sections: [], notices: [] }
    : await extractManuscript(bytes, file.format);
  const { data, error } = await writer().from("research_manuscript_imports").insert({
    project_id: projectId, owner_id: session.id, file_name: file.name, format: file.format, size_bytes: bytes.length,
    sha256, purpose, original: "\\x" + bytes.toString("hex"), ...extraction,
  }).select(detail).single();
  if (error?.code === "23505") return findImport(session, projectId, "sha256", sha256, purpose);
  if (error) throw error;
  return data as unknown as ManuscriptImport;
}

export async function downloadManuscript(session: Session, projectId: string, importId: string) {
  const { data, error } = await writer().from("research_manuscript_imports").select("file_name,original,size_bytes")
    .eq("owner_id", session.id).eq("project_id", projectId).eq("id", importId).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { file_name, original, size_bytes } = data as { file_name: string; original: string; size_bytes: number };
  if (!Number.isSafeInteger(size_bytes) || size_bytes < 1 || size_bytes > manuscriptMaxBytes ||
      !original.startsWith("\\x") || original.length !== size_bytes * 2 + 2) throw new Error("Invalid archived manuscript.");
  return { fileName: file_name, bytes: new Uint8Array(Buffer.from(original.slice(2), "hex")) };
}

// Keep the archive immutable. Both preview and apply derive their sections from
// the owner's stored original, never from a browser-supplied document.
export async function refreshWordImport(session: Session, projectId: string, file: ManuscriptImport, signal: AbortSignal):
  Promise<{ manuscript: ManuscriptImport; extractionId: string } | { error: string; status: number } | null> {
  if (file.format !== "docx" || file.purpose !== "manuscript") {
    return { error: "Only archived Word manuscripts can be read again.", status: 422 };
  }
  // The import RPC only accepts archives originally stored in these two states.
  if (file.state !== "ready" && file.state !== "partial") {
    return { error: "This archive has no mappable sections. Upload a newly saved Word document.", status: 422 };
  }
  if (!Number.isSafeInteger(file.size_bytes) || file.size_bytes < 1 || file.size_bytes > manuscriptMaxBytes) {
    return { error: "The original must be a nonempty Word file up to 3 MB.", status: 422 };
  }
  const original = await downloadManuscript(session, projectId, file.id);
  if (!original) return null;
  const { bytes } = original;
  if (bytes.length !== file.size_bytes || !matchesManuscriptFormat(bytes, "docx")) {
    return { error: "PenPal couldn’t verify the archived Word file. The saved import is unchanged.", status: 422 };
  }
  signal.throwIfAborted();
  const failure = await uploadScanFailure(bytes, signal);
  if (failure) return { status: failure.status, error: failure.status === 422
    ? "The safety scan blocked this archived file. The saved import is unchanged."
    : "PenPal couldn’t complete the safety scan. Try reading the Word file again later." };
  signal.throwIfAborted();
  const extraction = await extractManuscript(bytes, "docx");
  signal.throwIfAborted();
  if (!extraction.sections.length) {
    return { error: "No new sections could be read from this file. The saved import is unchanged.", status: 422 };
  }
  const extractionId = createHash("sha256").update(JSON.stringify([projectId, file.id, bytes.length]))
    .update(bytes).update(JSON.stringify(extraction)).digest("hex");
  return { manuscript: { ...file, ...extraction }, extractionId };
}

export async function applyManuscriptImport(session: Session, project: Project, file: ManuscriptImport,
  input: { version: number; operationId: string; mapping: ImportTarget[] }) {
  // Outline expansion and section mapping rebuild the document. Validate the
  // stored shape first, including the original base of a retried operation.
  let base = editableDraft(project.draft, project.pathway, project.mode);
  if (!base) return { status: "incompatible-draft" } as const;
  if (input.version > project.draft_version) return { status: "conflict" } as const;
  if (input.version < project.draft_version) {
    const revision = await readRevision(session, project, input.version, { expandOutline: false });
    if (!revision) return { status: "conflict" } as const;
    base = editableDraft(revision.document, project.pathway, project.mode);
    if (!base) return { status: "incompatible-draft" } as const;
  }
  const document = appendImportedSections(base, file.sections, input.mapping, input.operationId);
  if (!document) return { status: "invalid-mapping" } as const;
  const { data, error } = await writer().rpc("apply_research_manuscript_import", {
    p_owner_id: session.id, p_project_id: project.id, p_import_id: file.id, p_base_version: input.version,
    p_operation_id: input.operationId, p_document: document, p_mapping: input.mapping,
  });
  if (error) throw error;
  return data as CommitResult;
}
