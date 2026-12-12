"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Modal } from "@/components/primitives";
import { ProjectRequestError, requestJson } from "@/lib/api-client";
import type { AlignmentFinding, AlignmentReport } from "@/lib/manuscript-alignment";
import { stageLabels } from "@/lib/research-profile";
import { projectPath } from "@/lib/workflow";

export function ManuscriptAlignmentDialog({ projectId, version, onJump, onClose }: {
  projectId: string; version: number; onJump: (finding: AlignmentFinding, version: number) => void; onClose: () => void;
}) {
  const [report, setReport] = useState<AlignmentReport>();
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void requestJson<AlignmentReport>("/api/projects/" + projectId + "/alignment?version=" + version, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
    }).then((data) => { if (!controller.signal.aborted) setReport(data); })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setStale(failure instanceof ProjectRequestError && failure.status === 409);
        setError(failure instanceof Error ? failure.message : "The alignment check could not be completed.");
      });
    return () => controller.abort();
  }, [projectId, version, attempt]);

  return <Modal title="Check research alignment" onClose={onClose}>
    {!report && !error && <p role="status">Checking the saved draft…</p>}
    {error && <div className="notice warning" role="alert">
      <p>{error}</p>
      {!stale && <button className="text-button inline-link" type="button" onClick={() => {
        setError("");
        setAttempt((count) => count + 1);
      }}>Try again</button>}
    </div>}
    {report && <div className="form-stack">
      <p className="profile-field-note">Saved draft revision {report.draftVersion + 1} · {report.profileVersion
        ? "Research profile revision " + report.profileVersion : "Starting research profile"} · {stageLabels[report.stage]}</p>
      <p>Review differences in labelled objectives, hypotheses, variables, and key terms, along with common tense changes in methods and results.</p>
      <p><Link className="inline-link" href={projectPath(projectId, "profile")}>Open research profile</Link></p>
      {report.findings.length === 0 ? <p role="status">No wording or tense differences were detected by these checks.</p>
        : <p role="status">{report.findings.length} {report.findings.length === 1 ? "item" : "items"} to review{report.limited ? " (showing the first 40)" : ""}.</p>}
      <ul className="project-result-list" aria-label="Alignment findings">
        {report.findings.map((finding, index) => <li className="panel detail-panel form-stack" key={index}>
          <h3>{finding.title}</h3>
          {finding.profileText && <p><strong>Research profile</strong> {finding.profileText}</p>}
          <blockquote className="notice writing-selection">{finding.excerpt}</blockquote>
          <p>{finding.message}</p>
          <div><button className="text-button inline-link" type="button" onClick={() => onJump(finding, report.draftVersion)}>
            Open {finding.section?.title ?? "manuscript"} · paragraph {finding.paragraph}
          </button></div>
        </li>)}
      </ul>
    </div>}
  </Modal>;
}
