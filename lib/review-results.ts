import type { AnalysisRun } from "./analysis-run.ts";
import { linkedResultsTable } from "./analysis-reference.ts";
import { prepareResults, type ResultsPreview } from "./analysis-writing.ts";
import { compareResults, manuscriptRuns, resultsPageSize } from "./results-trace.ts";
import type { ReviewFinding } from "./review-model.ts";
import type { Draft } from "./workflow.ts";

type LoadRuns = (ids: string[]) => Promise<(AnalysisRun & { dataset_id: string })[]>;
type Issue = Omit<ReviewFinding, "key" | "claim">;

// Use the same placements and comparisons as the reader's Results tab. Limit
// distinct lookups, not occurrences. Keep raw datasets and result values out of
// the review report, which can be included in the manuscript's evidence appendix.
export async function reviewReportedResults(document: Draft, load: LoadRuns) {
  const findings: Issue[] = [];
  const places = manuscriptRuns(document, ({ section, title, paragraph }) => {
    findings.push({ category: "evidence", severity: "critical", title: "Analysis reference is incomplete",
      location: { section: section ? { id: section, title } : null, paragraph: paragraph || null },
      rationale: "A run reference or table caption has an unreadable run ID.",
      fix: "Open the saved analysis in Data. Restore its full reference or table caption in Write, then save the manuscript." });
  });
  const ids = Array.from(new Set(places.map(place => place.reference.id)));
  const limit = 24;
  const previews = new Map<string, ResultsPreview | null>();
  let limited = ids.length > limit;
  for (let offset = 0; offset < Math.min(ids.length, limit); offset += resultsPageSize) {
    const batch = ids.slice(offset, Math.min(limit, offset + resultsPageSize));
    try {
      const runs = await load(batch);
      for (const id of batch) {
        const run = runs.find(row => row.id === id);
        previews.set(id, run ? prepareResults(run, run.dataset_id) : null);
      }
    } catch {
      // A failed lookup is incomplete coverage, never evidence of a missing run.
      limited = true;
      break;
    }
  }
  for (const [index, place] of places.entries()) {
    const preview = previews.get(place.reference.id);
    if (preview === undefined) continue;
    const details = {
      category: "evidence" as const,
      reportedResult: { ordinal: index + 1, page: Math.floor(index / resultsPageSize) + 1 },
      location: { section: place.section ? { id: place.section, title: place.title } : null, paragraph: place.paragraph || null },
    };
    const comparison = preview && compareResults(place, preview);
    if (!preview || !comparison) {
      findings.push({ ...details, severity: "critical", title: "Reported result cannot be verified",
        rationale: "The reference has no matching completed run with consistent settings in this project.",
        fix: "Check result " + (index + 1) + " against Data. Insert the reference from the correct completed run and save the manuscript." });
      continue;
    }
    const { changes, warnings } = comparison;
    const absentTable = place.table && !linkedResultsTable(preview, place.table.reference);
    if (changes.length || absentTable) {
      const first = changes[0];
      findings.push({ ...details, severity: "critical", title: "Reported table differs from the saved run",
        rationale: (first ? changes.length + (changes.length === 1 ? " cell differs." : " cells differ.") : "No generated table matches this reference."),
        fix: "Compare result " + (index + 1) + (first ? " starting at row " + first.row + ", column " + first.column : "") +
          ". Correct the table or its reference in Write and save the manuscript." });
    }
    if (comparison.numbers?.length || comparison.labels?.length) {
      findings.push({ ...details, severity: "critical", title: comparison.labels?.length
        ? "Reported measurement or group differs from the saved run" : "Reported numbers differ from the saved run",
        rationale: warnings.join(" "),
        fix: "Compare result " + (index + 1) + " with the saved summary. Correct the changed values or labels, or link the right run, then save the draft." });
    } else if (warnings.length && !absentTable) {
      findings.push({ ...details, severity: "major", title: "Check the wording and source of a reported result",
        rationale: warnings.join(" "),
        fix: "Compare result " + (index + 1) + " with the saved summary, method, dataset revision and cautions. Correct any inaccuracies or record your review." });
    }
  }
  return { findings, limited };
}
