import { z } from "zod";
import { methodText } from "./methods-planning.ts";

export const ethicsTopics = ["consent", "confidentiality", "sensitivePopulations", "permissions", "dataHandling"] as const;
export const ethicsGuidance = {
  consent: { title: "Consent", prompt: "Record how people will receive study information, give consent, and withdraw." },
  confidentiality: { title: "Confidentiality", prompt: "Describe how identifiers will be removed or protected and who can see them." },
  sensitivePopulations: { title: "Sensitive populations", prompt: "Identify applicable safeguards and any additional review needed." },
  permissions: { title: "Institutional approval and permissions", prompt: "List the bodies, sites, or data owners whose permission you need." },
  dataHandling: { title: "Data handling", prompt: "Record storage, access, retention, and disposal arrangements." },
} as const satisfies Record<typeof ethicsTopics[number], { title: string; prompt: string }>;

export const checklistStates = ["unreviewed", "planned", "documented", "not-applicable"] as const;
export const checklistLabels = { unreviewed: "Unreviewed", planned: "Action planned", documented: "Documented",
  "not-applicable": "Not applicable" } as const;
export const approvalStates = ["unrecorded", "preparing", "submitted", "approved", "exempt", "changes-requested", "declined"] as const;
export const approvalLabels = { unrecorded: "Status unrecorded", preparing: "Preparing submission", submitted: "Submitted",
  approved: "Approval received", exempt: "Exemption received", "changes-requested": "Changes requested", declined: "Declined" } as const;

export const methodsEthicsSchema = z.strictObject({
  approval: z.enum(approvalStates),
  decisionNote: methodText(1500),
  attachmentId: z.uuid().nullable(),
  checklist: z.record(z.enum(ethicsTopics), z.strictObject({ state: z.enum(checklistStates), note: methodText(1000) })),
  limitations: methodText(1800),
});
export type MethodsEthics = z.infer<typeof methodsEthicsSchema>;

const unreviewed = { state: "unreviewed", note: "" } as const;
export const blankMethodsEthics: MethodsEthics = { approval: "unrecorded", decisionNote: "", attachmentId: null,
  checklist: { consent: unreviewed, confidentiality: unreviewed, sensitivePopulations: unreviewed,
    permissions: unreviewed, dataHandling: unreviewed }, limitations: "" };

export const ethicsFilePath = (projectId: string, attachmentId: string) =>
  "/api/projects/" + projectId + "/imports/" + attachmentId + "?download=1";
