import Link from "next/link";
import { ArrowRight, FileText } from "lucide-react";
import { draftOverview } from "@/lib/draft-overview";
import { projectPath, type Draft } from "@/lib/workflow";

function count(n: number, label: string) {
  return n.toLocaleString("en") + " " + label + (n === 1 ? "" : "s");
}

export function SavedSections({ projectId, version, document, previous }: {
  projectId: string; version: number; document: Draft; previous?: Draft;
}) {
  const sections = draftOverview(document, previous);
  const changed = sections.filter(section => section.changed);
  const write = projectPath(projectId, "write");
  const wordCount = sections.reduce((total, section) => total + section.words, 0);
  const citationCount = sections.reduce((total, section) => total + section.citations, 0);
  const tableCount = sections.reduce((total, section) => total + section.tables, 0);
  const figureCount = sections.reduce((total, section) => total + section.figures, 0);
  const saved = version > 0 || wordCount + citationCount + tableCount + figureCount > 0;
  if (!saved) return null;

  return <section className="panel overview-card saved-sections" aria-labelledby="saved-sections-label">
    <div className="heading-actions">
      <div><h2 id="saved-sections-label">Continue writing</h2>
        <p>Saved revision {version + 1} · {count(wordCount, "word")} in section text · {count(citationCount, "citation")}
          {tableCount > 0 && " · " + count(tableCount, "table")}{figureCount > 0 && " · " + count(figureCount, "figure")}</p>
      </div>
      <Link className="inline-link" href={write + "&review=citations"}>Check citations<ArrowRight size={16} aria-hidden="true" /></Link>
    </div>
    {changed.length > 0 && <div className="resume-section">
      <strong>Changed in this revision</strong>
      <ul>{changed.map(({ id, title }) => <li key={id}>
        <Link href={write + "&section=" + id} prefetch={false}>Resume {title}</Link>
      </li>)}</ul>
    </div>}
    <details>
      <summary>Browse {count(sections.length, "section")}</summary>
      <ul>{sections.map(({ id, level, title, words, tables, figures, citations }) =>
        <li key={id} className={level === 2 ? "saved-subsection" : undefined}>
          <FileText size={16} aria-hidden="true" />
          <Link href={write + "&section=" + id} prefetch={false}>{title}</Link>
          <span>{[
            words ? count(words, "word") : "",
            tables ? count(tables, "table") : "",
            figures ? count(figures, "figure") : "",
            citations ? count(citations, "citation") : "",
          ].filter(Boolean).join(" · ") || "No saved content"}</span>
        </li>)}</ul>
    </details>
  </section>;
}
