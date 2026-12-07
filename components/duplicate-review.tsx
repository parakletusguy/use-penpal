import Link from "next/link";
import { useEffect, useRef } from "react";
import { sourcePath, type DuplicateReview, type SourceComparison } from "@/lib/workflow";

function SourceDetails({ source }: { source: SourceComparison }) {
  const metadata = [source.authors.slice(0, 3).join(", "), source.year, source.publication].filter(Boolean).join(" · ");
  return <>
    <p><strong>{source.title}</strong></p>
    {metadata && <p>{metadata}</p>}
    <p>{source.doi ? "DOI " + source.doi : "DOI unavailable"}</p>
  </>;
}

export function DuplicateReviewDetails({ projectId, review, saving, error, onBack, onKeep }: {
  projectId: string;
  review: DuplicateReview;
  saving: boolean;
  error: string;
  onBack: () => void;
  onKeep: () => void;
}) {
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { reviewHeading.current?.focus({ preventScroll: true }); }, [review]);

  return <div className="form-stack">
    <p>Compare the details. Open a saved source if it’s the same work, or keep the sources as separate records.</p>
    <section className="source-comparison">
      <h3 ref={reviewHeading} tabIndex={-1}>Source to add</h3>
      <SourceDetails source={review.incoming} />
    </section>
    <section className="source-comparison">
      <h3>Already saved</h3>
      <ul>{review.candidates.map((source) => <li key={source.id}>
        <SourceDetails source={source} />
        {!saving && <Link className="inline-link" href={sourcePath(projectId, source.id)}>Open saved source
            <span className="sr-only"> {source.title}</span>
          </Link>}
      </li>)}</ul>
    </section>
    {error && <p className="notice warning" role="alert">{error}</p>}
    <div className="dialog-actions">
      <button className="button secondary" type="button" disabled={saving} onClick={onBack}>Go back</button>
      <button className="button primary" type="button" disabled={saving} onClick={onKeep}>
        {saving ? "Saving source…" : "Keep separate"}
      </button>
    </div>
  </div>;
}
