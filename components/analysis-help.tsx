import { Download } from "lucide-react";
import { downloadSheet } from "@/lib/spreadsheet-csv";

function downloadExample() {
  downloadSheet("class-size-example.csv", [
    ["class_size", "assessment_score"],
    [15, 72], [15, 80], [15, 76], [15, 84],
    [25, 68], [25, 74], [25, 70], [25, 76],
  ]);
}

export function AnalysisHelp() {
  return <details id="analysis-help" className="panel detail-panel export-details">
    <summary>Try a two-group comparison</summary>
    <div className="guide-excerpt">
      <p>Practise with eight synthetic scores. Assume the observations are independent for this example.</p>
      <div className="project-action-buttons analysis-export-actions">
        <button type="button" className="button secondary" onClick={downloadExample}>
          <Download size={17} aria-hidden="true" />Download example CSV
        </button>
      </div>
      <ol>
        <li>Choose the example file and select <strong>Import dataset</strong>. Imports require the file scanner.</li>
        <li>In <strong>Data dictionary</strong>, use <strong>Column to inspect</strong> to set class_size to <strong>Text</strong> and
          assessment_score to <strong>Number</strong>. Select <strong>Save cleaning revision</strong> if you made changes.</li>
        <li>Under <strong>Statistical analysis</strong>, choose an available engine (Python or jamovi) and
          select <strong>Welch t-test</strong>. New runs need that engine’s worker online.</li>
        <li>Set <strong>First column</strong> to assessment_score and <strong>Grouping column</strong> to class_size.
          Enter 15 for <strong>First group</strong> and 25 for <strong>Second group</strong>. Select <strong>Run analysis</strong>.</li>
      </ol>
      <p>PenPal subtracts the second mean from the first. Here, 78 − 72 gives a 6-point difference.
        The 95% confidence interval includes zero. Check <strong>Assumptions and provenance</strong> before reporting the result.</p>
      <p>Use <strong>Copy run reference</strong> and paste it below your results. To reopen the result, open the same dataset,
        paste the reference into <strong>Run ID or manuscript reference</strong> and select <strong>Find saved run</strong>.
        Choose <strong>Download reproducibility package</strong> for the script and private data.</p>
      <p className="profile-field-note">Moving from SPSS or jamovi? Export your data as CSV or XLSX before importing.
        Keep the original .sav or .omv file for desktop work. Use <strong>Download cleaned CSV</strong> to take saved changes back.</p>
    </div>
  </details>;
}
