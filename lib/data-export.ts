import { createHash } from "node:crypto";
import { strToU8, zipSync, type Zippable } from "fflate";
import { projectIdSchema } from "./workflow.ts";

type ExportFile = {
  id: string;
  projectId: string;
  name: string;
  format: string;
  kind: "manuscripts" | "datasets";
  sha256: string;
  base64: string;
};

type OriginalMetadata = { id: string; file_name: string; format: string; size_bytes: number; sha256: string };

export type DataSnapshot = {
  schemaVersion: 1;
  exportedAt: string;
  scope: "account" | "project";
  account: { id: string; [key: string]: unknown } | null;
  projects: Array<{
    project: { id: string; owner_id: string };
    datasets: OriginalMetadata[];
    manuscriptImports: OriginalMetadata[];
    [key: string]: unknown;
  }>;
};

export type DataSnapshotResult = { status: "not-found" | "too-large" }
  | { status: "ready"; data: DataSnapshot; files: ExportFile[] };

// Check the privileged RPC response against the authenticated request before writing any bytes.
function validateScope(data: DataSnapshot, ownerId: string, projectId: string | null) {
  if (data.schemaVersion !== 1 || !Array.isArray(data.projects) || (projectId === null
    ? data.scope !== "account" || data.account?.id !== ownerId
    : data.scope !== "project" || data.account !== null || data.projects.length !== 1)) {
    throw new Error("Invalid export scope.");
  }

  const projects = new Set<string>();
  const originals = new Map<string, OriginalMetadata>();
  for (const entry of data.projects) {
    const { id, owner_id } = entry.project;
    if (owner_id !== ownerId || !projectIdSchema.safeParse(id).success || projects.has(id)
      || (projectId !== null && id !== projectId.toLowerCase())) throw new Error("Invalid export project.");
    projects.add(id);
    for (const rows of Object.values(entry)) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        if (("owner_id" in row && row.owner_id !== ownerId) || ("project_id" in row && row.project_id !== id)) {
          throw new Error("Invalid export record.");
        }
      }
    }
    for (const kind of ["datasets", "manuscripts"] as const) {
      const files = kind === "datasets" ? entry.datasets : entry.manuscriptImports;
      for (const file of files) {
        const key = `${id}/${kind}/${file.id}`;
        if (originals.has(key)) throw new Error("Duplicate export metadata.");
        originals.set(key, file);
      }
    }
  }
  return originals;
}

// A legacy snapshot without marker history cannot establish that no evidence was removed.
// These records can outlive a successful recheck. Only Review calculates pending work.
export function dataExportInventory(data: DataSnapshot) {
  const missingReassessmentProjectIds: string[] = [];
  let reassessments = 0;
  let notes = 0;
  let originalFiles = 0;
  for (const entry of data.projects) {
    const { id, owner_id } = entry.project;
    if (!Array.isArray(entry.notes)) throw new Error("Missing project export notes.");
    notes += entry.notes.length;
    originalFiles += entry.manuscriptImports.length + entry.datasets.length;
    const markers = entry.claimReassessments;
    if (markers === undefined) missingReassessmentProjectIds.push(id);
    else {
      if (!Array.isArray(markers) || markers.some(row => row?.owner_id !== owner_id || row?.project_id !== id)) {
        throw new Error("Invalid reassessment history.");
      }
      reassessments += markers.length;
    }
  }
  return { projects: data.projects.length, notes, originalFiles,
    claimReassessments: missingReassessmentProjectIds.length ? null : reassessments,
    missingReassessmentProjectIds };
}

export function packageDataExport(
  result: Extract<DataSnapshotResult, { status: "ready" }>,
  session: { id: string; email: string },
  projectId: string | null,
) {
  const { data, files } = result;
  const originals = validateScope(data, session.id, projectId);
  const archive: Zippable = Object.create(null);
  const manifest = files.map((file) => {
    const formats = file.kind === "manuscripts" ? ["docx", "pdf", "txt"] : ["csv", "xlsx"];
    const key = `${file.projectId}/${file.kind}/${file.id}`;
    const metadata = originals.get(key);
    if (!metadata || metadata.format !== file.format || metadata.file_name !== file.name || metadata.sha256 !== file.sha256
      || !projectIdSchema.safeParse(file.id).success || !projectIdSchema.safeParse(file.projectId).success
      || !["manuscripts", "datasets"].includes(file.kind) || !formats.includes(file.format)) {
      throw new Error("Invalid project export file metadata.");
    }
    const path = `projects/${file.projectId}/files/${file.kind}/${file.id}.${file.format}`;
    originals.delete(key);
    const bytes = Buffer.from(file.base64, "base64");
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw new Error("Invalid project export file hash.");
    if (metadata.size_bytes !== bytes.length) throw new Error("Invalid project export file size.");
    archive[path] = [bytes, { level: 0 }];
    return { projectId: file.projectId, id: file.id, kind: file.kind, originalName: file.name,
      path, sha256: file.sha256, sizeBytes: bytes.length };
  });
  if (originals.size) throw new Error("Missing project export file.");
  archive["penpal-data.json"] = strToU8(JSON.stringify({
    ...data,
    account: data.account ? { ...data.account, email: session.email } : null,
    inventory: dataExportInventory(data),
    originalFiles: manifest,
  }));
  return zipSync(archive, { level: 3, mtime: new Date(2020, 0, 1) });
}
