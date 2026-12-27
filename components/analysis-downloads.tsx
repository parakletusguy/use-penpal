export function AnalysisDownloads({ base, compact = false, frequencyCsv = false }: {
  base: string; compact?: boolean; frequencyCsv?: boolean;
}) {
  const style = compact ? "inline-link" : "button secondary";
  return <div className="form-stack">
    {frequencyCsv && <div>
      <p>Only category labels, counts and shares. Check for identifying labels or small groups before sharing.</p>
      <a className={style} href={base + "frequencies"}>Download frequency table (CSV)</a>
    </div>}
    <p>Both packages include every input row, even those excluded from the results.
      Check labels and values for identifiers before sharing.</p>
    <div>
      <p>Only the columns used in this run and their dictionary.</p>
      <a className={style} href={base + "selected"}>Download selected columns package</a>
    </div>
    <div>
      <p>All retained columns and their dictionary, including fields outside this run.</p>
      <a className={style} href={base + "package"}>{compact ? "Reproducibility package" : "Download reproducibility package"}</a>
    </div>
  </div>;
}
