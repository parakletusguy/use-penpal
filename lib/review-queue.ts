import { reviewCategories, reviewClaimLabel, reviewSeverity, type ReviewFinding, type ReviewLocation, type ReviewReport } from "./review-model.ts";
import type { Cell } from "./spreadsheet-csv.ts";

type Filters = { filter: "all" | "blocking" | ReviewFinding["severity"]; decisionFilter: string; category: string; section: string };
const sectionId = (location?: ReviewLocation) => location?.section?.id ?? "-";
const sectionTitle = (location?: ReviewLocation) => location?.section?.title ?? "Whole manuscript";

export function reviewQueue(report: ReviewReport | undefined, { filter, decisionFilter, category, section }: Filters) {
  const findings = report?.findings ?? [];
  const decisions = new Map(report?.decisions.map((decision) => [decision.finding_key, decision]));
  const stateOf = (finding: ReviewFinding) => decisions.get(finding.key)?.state ?? "open";
  const blocks = (finding: ReviewFinding) => finding.severity === "critical" ||
    (finding.severity === "major" && stateOf(finding) === "open");
  const sections = new Map<string, string>();
  for (const { key, severity, location, earlier } of findings) {
    const decision = decisions.get(key);
    if (severity === "critical" && decision?.state === "resolved") decisions.set(key, { ...decision, state: "open" });
    sections.set(sectionId(location), sectionTitle(location));
    if (earlier) sections.set(sectionId(earlier), sectionTitle(earlier));
  }
  const categories = new Set(findings.map(item => item.category));
  const visible = findings.filter(finding =>
    (filter === "all" || finding.severity === filter || (filter === "blocking" && blocks(finding))) &&
    (!decisionFilter || stateOf(finding) === decisionFilter) &&
    (!category || finding.category === category) &&
    (!section || sectionId(finding.location) === section || (finding.earlier && sectionId(finding.earlier) === section)));
  const blocking = findings.filter(blocks).length;
  const hidden = blocking - visible.filter(blocks).length;
  const critical = findings.filter(({ severity }) => severity === "critical").length;
  const resolved = findings.filter(finding => stateOf(finding) === "resolved").length;
  const pending = visible.filter(finding => stateOf(finding) !== "resolved");
  const summary = !report ? "" : [
    report.limited ? "Review incomplete." : "",
    "Revision " + (report.version + 1) + " ·",
    findings.length ? `${critical} critical · ${findings.length - critical - resolved} to review · ${resolved} resolved`
      : report.limited ? "No findings from the checks that finished." : "These checks found no issues in the saved revision.",
  ].filter(Boolean).join(" ");

  // The local worklist includes locators and actions. Rationales can contain private reviewer notes.
  function correctionList(projectTitle: string): Cell[][] {
    if (!report || !pending.length) return [];
    return [
      ["Project", "Draft revision", "Profile revision", "Finding", "Category", "Severity", "Decision", "Blocks verified export",
        "Section", "Paragraph", "Matching section", "Matching paragraph", "Source", "Claim check", "Suggested fix",
        "Unresolved outside this list", "Blocking findings outside this list", "Review limited"],
      ...pending.map(item => [
        projectTitle, report.version + 1, report.profileVersion, item.title, reviewCategories[item.category],
        reviewSeverity[item.severity], stateOf(item), blocks(item),
        sectionTitle(item.location), item.location?.paragraph ?? null,
        item.earlier ? sectionTitle(item.earlier) : null, item.earlier?.paragraph ?? null,
        item.source?.title ?? null, item.claim ? reviewClaimLabel(item.claim) : null, item.fix,
        findings.length - resolved - pending.length, hidden, report.limited,
      ]),
    ];
  }

  return { decisions, findings, sections, categories, visible, blocking, hidden, critical, resolved, summary,
    pendingCount: pending.length, correctionList };
}
