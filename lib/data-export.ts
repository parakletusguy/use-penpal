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

export type DataSnapshot = {
  schemaVersion: 1;
  exportedAt: string;
  scope: "account" | "project";
  account: { id: string; [key: string]: unknown } | null;
  projects: Array<{ project: { id: string }; [key: string]: unknown }>;
};

export type DataSnapshotResult = { status: "not-found" | "too-large" }
  | { status: "ready"; data: DataSnapshot; files: ExportFile[] };

export function packageDataExport(result: Extract<DataSnapshotResult, { status: "ready" }>, email: string) {
  const { data, files } = result;
  const projectIds = new Set(data.projects.map(({ project }) => project.id));
  const archive: Zippable = Object.create(null);
  const manifest = files.map((file) => {
    const formats = file.kind === "manuscripts" ? ["docx", "pdf", "txt"] : ["csv", "xlsx"];
    if (!projectIds.has(file.projectId) || ![file.projectId, file.id].every((id) => projectIdSchema.safeParse(id).success)
      || !["manuscripts", "datasets"].includes(file.kind) || !formats.includes(file.format)) {
      throw new Error("Invalid project export file metadata.");
    }
    const path = `projects/${file.projectId}/files/${file.kind}/${file.id}.${file.format}`;
    if (Object.hasOwn(archive, path)) throw new Error("Duplicate project export file.");
    const bytes = Buffer.from(file.base64, "base64");
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw new Error("Invalid project export file hash.");
    archive[path] = [bytes, { level: 0 }];
    return { projectId: file.projectId, id: file.id, kind: file.kind, originalName: file.name,
      path, sha256: file.sha256, sizeBytes: bytes.length };
  });
  archive["penpal-data.json"] = strToU8(JSON.stringify({
    ...data,
    account: data.account ? { ...data.account, email } : null,
    originalFiles: manifest,
  }));
  return zipSync(archive, { level: 3, mtime: new Date(2020, 0, 1) });
}
