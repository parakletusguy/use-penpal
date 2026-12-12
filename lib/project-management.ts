import { z } from "zod";
import { draftVersionSchema, projectInput, type Project } from "./workflow.ts";

export const projectFolders = ["active", "archived", "trashed"] as const;
export type ProjectFolder = typeof projectFolders[number];
export const folderLabels: Record<ProjectFolder, string> = { active: "Active", archived: "Archived", trashed: "Trash" };
export const projectFolderPath = (folder: ProjectFolder) => folder === "active" ? "/app" : "/app?folder=" + folder;

export type ProjectSummary = Pick<Project, "id" | "title" | "pathway" | "mode" | "updated_at"> & {
  lifecycle: ProjectFolder; management_version: number;
};

const version = { version: draftVersionSchema, operationId: z.uuid() };
const title = { title: projectInput.shape.title };
export const projectManagementInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("rename"), ...version, ...title }),
  z.strictObject({ action: z.literal("duplicate"), ...version, ...title }),
  z.strictObject({ action: z.literal("archive"), ...version }),
  z.strictObject({ action: z.literal("trash"), ...version }),
  z.strictObject({ action: z.literal("restore"), ...version }),
]);
export type ProjectManagementInput = z.infer<typeof projectManagementInput>;
export type ProjectAction = ProjectManagementInput["action"];

export const projectActions: Record<ProjectFolder, ProjectAction[]> = {
  active: ["rename", "duplicate", "archive", "trash"],
  archived: ["rename", "duplicate", "restore", "trash"],
  trashed: ["restore"],
};
