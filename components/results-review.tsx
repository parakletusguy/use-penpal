import Link from "next/link";
import { ResultFocus } from "@/components/result-focus";
import { AnalysisDownloads } from "@/components/analysis-downloads";
import { readManuscriptRuns, type AnalysisScope } from "@/lib/analysis-run-store";
import { prepareResults, type ResultsPreview } from "@/lib/analysis-writing";
import { linkedResultsTable } from "@/lib/analysis-reference";
import { compareResults, manuscriptRuns, resultsPage, type ResultsLocation } from "@/lib/results-trace";
import { reviewResultPath, reviewResultTarget, type ResultRequest } from "@/lib/review-model";
import { projectPath, type Draft } from "@/lib/workflow";

function Comparison({ place, preview, projectId }: {
  place: ResultsLocation; preview: ResultsPreview; projectId: string;
}) {
  const comparison = compareResults(place, preview);
  if (!comparison) return <p className="notice warning">This run does not match the selected reference.</p>;
  const { changes, warnings } = comparison;
  const savedTable = linkedResultsTable(preview, place.table?.reference);
  const download = "/api/projects/" + projectId + "/datasets/" + preview.datasetId + "/analysis?run=" + preview.id + "&download=";
  return <>
    {!!warnings.length && <ul className="notice warning">
      {warnings.map(warning => <li key={warning}>{warning}</li>)}
    </ul>}
    {comparison.labels && <table>
      <caption>Changed labels in the summary</caption>
      <thead><tr><th scope="col">Position in text</th><th scope="col">Draft</th><th scope="col">Saved run</th></tr></thead>
      <tbody>{comparison.labels.map(({ position, draft, saved }) => <tr key={position}>
        <th scope="row">Label {position}</th>
        <td>{draft}</td><td>{saved}</td>
      </tr>)}</tbody>
    </table>}
    {comparison.numbers && <table>
      <caption>Changed numbers in the summary</caption>
      <thead><tr><th scope="col">Position in text</th><th scope="col">Draft</th><th scope="col">Saved run</th></tr></thead>
      <tbody>{comparison.numbers.map(({ position, draft, saved }) => <tr key={position}>
        <th scope="row">Number {position}</th>
        <td>{draft}</td><td>{saved}</td>
      </tr>)}</tbody>
    </table>}
    {changes.length > 0 ? <>
      <p className="notice warning">{changes.length} {changes.length === 1 ? "cell differs" : "cells differ"} from the recorded table.</p>
      <table><caption>Changed cells</caption>
        <thead><tr><th scope="col">Location</th><th scope="col">Draft</th><th scope="col">Saved run</th></tr></thead>
        <tbody>{changes.map(({ row, column, draft, saved }) => <tr key={row + "-" + column}>
          <th scope="row">Row {row}, column {column}</th>
          {[draft, saved].map((value, i) => <td key={i}>{value === undefined ? <em>Missing</em> : value || <em>Blank</em>}</td>)}
        </tr>)}</tbody>
      </table>
    </> : place.table && savedTable && <p>All linked table cells match the saved run.</p>}
    {!warnings.length && <p>The summary and run reference match the saved output.</p>}
    <div className="trace-pair">
      <div><strong>Preceding text</strong><p>{place.preceding || "No adjacent paragraph"}</p></div>
      <div><strong>Saved summary</strong><p>{preview.summary}</p></div>
    </div>
    {preview.warnings.map((warning, index) => <p className="notice warning" key={index}>{warning}</p>)}
    <details>
      <summary>Run details and downloads</summary>
      <p>{preview.source}</p>
      {preview.assumptions.map((line, index) => <p key={index}>{line}</p>)}
      {savedTable && <div tabIndex={0} role="region" className="dataset-grid-scroll" aria-label="Saved statistics">
        <table><caption>{savedTable === preview.frequencyTable ? "Saved frequencies by category" : "Saved statistics"}</caption>
          <thead><tr>{savedTable.rows[0].map((label, i) => <th key={i} scope="col">{label}</th>)}</tr></thead>
          <tbody>{savedTable.rows.slice(1).map(([label, ...cells], index) => <tr key={index}>
            <th scope="row">{label}</th>{cells.map((value, i) => <td key={i}>{value}</td>)}
          </tr>)}</tbody>
        </table>
      </div>}
      <a className="inline-link" href={download + "manifest"}>Download manifest</a>
      <AnalysisDownloads base={download} compact frequencyCsv={preview.frequencyCsv} />
    </details>
  </>;
}

export async function ResultsReview({ document, projectId, version, session, requested }: {
  document: Draft; projectId: string; version: number; session: AnalysisScope["session"]; requested: ResultRequest;
}) {
  const places = manuscriptRuns(document);
  const current = resultsPage(places, requested.resultPage);
  const jump = reviewResultTarget(requested, version, current);
  if (jump.stale) return <header className="page-heading">
    <ResultFocus as="h1">This result link is out of date</ResultFocus>
    <p>The saved draft is now revision {version + 1}. Result numbers can change when the manuscript changes.</p>
    <Link className="inline-link" prefetch={false} href={projectPath(projectId, "review")}>Open current manuscript review</Link>
  </header>;
  const { items, ids, start, pages, page } = current;
  const runs = await readManuscriptRuns({ session, projectId }, ids).catch(() => null);
  const saved = new Map<string, ResultsPreview>();
  for (const run of runs ?? []) {
    const preview = prepareResults(run, run.dataset_id);
    if (preview) saved.set(run.id, preview);
  }
  return <>
    <header className="page-heading">
      <h1>Check reported results</h1>
      <p>Revision {version + 1} · {places.length} linked {places.length === 1 ? "result" : "results"}</p>
      <p>Compare saved run references, nearby text and linked tables. Check any unlinked numbers and your interpretation separately.</p>
    </header>
    {!places.length && <section className="panel detail-panel result-trace">
      <h2>No run references found</h2>
      <p>Open a completed analysis in Data. Choose Review for manuscript, or copy the run reference into its own paragraph after your results. Save your draft and return here.</p>
      <div className="trace-actions"><Link className="button primary" href={projectPath(projectId, "data")}>Open Data</Link></div>
    </section>}
    {!runs && <p role="alert" className="notice warning">The saved runs could not be loaded. <a href={reviewResultPath(projectId, version, page, jump.ordinal)}>Try again</a></p>}
    {items.map((place, index) => {
      const preview = saved.get(place.reference.id);
      const target = projectPath(projectId, "write") + (place.paragraph
        ? "&paragraph=" + place.paragraph + "&reviewVersion=" + version : "&section=" + place.section);
      const ordinal = start + index + 1;
      const heading = ordinal + ". " + place.title + " · " + (place.paragraph ? "Paragraph " + place.paragraph : "Table");
      return <section className="panel detail-panel result-trace" id={"reported-result-" + ordinal} key={ordinal}>
        {jump.ordinal === ordinal && runs ? <ResultFocus as="h2">{heading}</ResultFocus> : <h2>{heading}</h2>}
        <p>{place.reference.text}</p>
        {preview ? <Comparison place={place} preview={preview} projectId={projectId} />
          : runs && <p className="notice warning">No matching completed run is available in this project. Check the original reference in Data.</p>}
        <div className="trace-actions">
          <Link className="inline-link" prefetch={false} href={target}>
            {place.paragraph ? "Open paragraph " + place.paragraph : "Open section"}
          </Link>
          {!preview && <Link className="inline-link" href={projectPath(projectId, "data")}>Open Data</Link>}
        </div>
      </section>;
    })}
    {pages > 1 && <nav className="review-nav" aria-label="Reported results pages">
      {page > 1 && <Link className="button secondary" href={reviewResultPath(projectId, version, page - 1)}>Previous</Link>}
      <span>Page {page} of {pages}</span>
      {page < pages && <Link className="button secondary" href={reviewResultPath(projectId, version, page + 1)}>Next</Link>}
    </nav>}
  </>;
}
