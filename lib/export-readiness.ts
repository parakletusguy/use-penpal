import type { ExportWarning, ManuscriptExport } from "./manuscript-export.ts";
import { reviewCategories, reviewClaimLabel, reviewSeverity, type ReviewReport } from "./review-model.ts";

type Check = { label: string; detail: string; passed: boolean };
export type ExportReadiness = {
  eligible: boolean;
  profileVersion: number | null;
  checks: Check[];
  findings: Array<{ key: string; title: string; category: string; severity: string; state: string; location: string; fix: string }>;
};

export function assessExportReadiness(version: number, report: ReviewReport | null, warnings: ExportWarning[], hasText: boolean): ExportReadiness {
  const matching = report?.version === version ? report : null;
  const checks: Check[] = [{ label: "Saved manuscript text", passed: hasText,
    detail: hasText ? "This revision contains manuscript text." : "Add manuscript text before confirming readiness." }];
  const findings: ExportReadiness["findings"] = [];
  if (matching) {
    const decisions = new Map(matching.decisions.map(({ finding_key, state }) => [finding_key, state]));
    let critical = 0;
    let unreviewed = 0;
    for (const finding of matching.findings) {
      const decision = decisions.get(finding.key) ?? "open";
      if (finding.severity === "critical") critical++;
      if (finding.severity === "major" && decision === "open") unreviewed++;
      const state = finding.severity === "critical" && decision === "resolved" ? "open" : decision;
      findings.push({ key: finding.key, title: finding.title, category: reviewCategories[finding.category],
        severity: reviewSeverity[finding.severity], state,
        location: [finding.location?.section?.title, finding.location?.paragraph && `Paragraph ${finding.location.paragraph}`,
          finding.claim && reviewClaimLabel(finding.claim), finding.reportedResult && "Result " + finding.reportedResult.ordinal,
          finding.earlier?.section && "Earlier in " + finding.earlier.section.title,
          finding.earlier?.paragraph && "Earlier paragraph " + finding.earlier.paragraph].filter(Boolean).join(" · "),
        fix: finding.fix });
    }
    checks.push(
      { label: "Review coverage", passed: !matching.limited, detail: matching.limited
        ? "Some checks were incomplete. Check linked results, review limits and unsupported text. Draft export is available."
        : "The checks completed for this saved revision." },
      { label: "Critical findings", passed: critical === 0, detail: critical === 0 ? "No critical findings were detected."
        : `${critical} critical ${critical === 1 ? "finding needs" : "findings need"} correction. Acknowledged critical findings still count.` },
      { label: "Major findings", passed: unreviewed === 0, detail: unreviewed === 0 ? "No major findings are awaiting a decision."
        : `${unreviewed} major ${unreviewed === 1 ? "finding needs" : "findings need"} a review decision.` },
    );
  } else {
    checks.push({ label: "Review coverage", passed: false, detail: "Review is unavailable for this saved revision. Draft export is available." });
  }
  const attention = warnings.filter(({ severity }) => severity === "attention").length;
  checks.push({ label: "Export checks", passed: attention === 0, detail: attention === 0 ? "No export warnings require correction."
    : `${attention} export ${attention === 1 ? "warning needs" : "warnings need"} correction.` });
  return { eligible: checks.every(({ passed }) => passed), profileVersion: matching?.profileVersion ?? null, checks, findings };
}

export function formatReadinessReport(manuscript: ManuscriptExport, readiness: ExportReadiness, confirmed: boolean) {
  const status = readiness.eligible && confirmed ? "Verified ready" : "Draft";
  return [
    manuscript.title, `Revision ${manuscript.version + 1} · Saved ${manuscript.savedAt} · ${status}`,
    ...(readiness.profileVersion === null ? [] : [`Research profile revision ${readiness.profileVersion}`]),
    "Readiness reflects PenPal’s manuscript checks.", "",
    ...readiness.checks.map(({ label, detail, passed }) => `${passed ? "Passed" : "Needs attention"} · ${label}\n${detail}\n`),
    ...readiness.findings.map(({ severity, title, location, state, category, fix }) =>
      `${severity} · ${title} · ${category} · ${state}${location ? ` · ${location}` : ""}\n${fix}\n`),
  ].join("\r\n");
}
