"use client";

import { useEttaUsage } from "@/components/etta-usage";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { selectSynthesisPassages, synthesisConsent, synthesisPassageKey, synthesisQuestions, synthesisThemes,
  type SynthesisResponse } from "@/lib/synthesis";
import { passagePath, type EvidenceHit } from "@/lib/workflow";

export function EvidenceSynthesis({ projectId, query, passages }: {
  projectId: string;
  query: string;
  passages: EvidenceHit[];
}) {
  const titleId = useId();
  const statusId = useId();
  const [result, setResult] = useState<SynthesisResponse | null>(null);
  const [usage, recordUsage] = useEttaUsage();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const selected = selectSynthesisPassages(passages);

  async function synthesise() {
    if (active.current || !selected.length) return;
    const controller = new AbortController();
    active.current = controller;
    setError("");
    setPending(true);
    try {
      const response = await requestJson<SynthesisResponse>("/api/projects/" + projectId + "/evidence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "synthesise", query, consent: synthesisConsent,
          passages: selected.map(({ text_id, passage_no }) => ({ text_id, passage_no })),
        }),
        signal: controller.signal,
      }, recordUsage);
      if (!controller.signal.aborted) setResult(response);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not group the passages.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <section className="panel detail-panel evidence-synthesis" aria-labelledby={titleId}>
    <h2 id={titleId}>Synthesis by theme</h2>
    <p id={statusId}>Send {selected.length} {selected.length === 1 ? "matched passage" : "matched passages"} to OpenAI to group excerpts for “{query}”.</p>
    <button type="button" className="button secondary" onClick={() => void synthesise()} disabled={pending} aria-describedby={statusId}>
      {pending ? "Grouping passages…" : "Send passages and group by theme"}
    </button>
    {pending && <p role="status">Etta is grouping the selected passages.</p>}
    {usage}
    {error && <p className="notice warning" role="alert">{error}</p>}
    {result && <>
      <p className="notice" role="status">
        Reviewed {result.passagesReviewed} {result.passagesReviewed === 1 ? "passage" : "passages"} from {result.sourcesReviewed}{" "}
        {result.sourcesReviewed === 1 ? "saved source" : "saved sources"}.
        {result.sourcesReviewed === 1 && " Save evidence from more sources to compare studies."}
      </p>
      {result.themes.length === 0 && <p>No themes were found in the passages reviewed.</p>}
      {result.themes.map((group) => <section key={group.theme} className="synthesis-theme">
        <h3>{synthesisThemes[group.theme]}</h3>
        <ul className="evidence-results">
          {group.excerpts.map((quote) => <li key={synthesisPassageKey(quote)} className="synthesis-excerpt">
            <blockquote className="supplied-text-body">{quote.excerpt}</blockquote>
            <Link className="inline-link" href={passagePath(projectId, quote)}>
              {quote.title} <ArrowRight size={16} aria-hidden="true" />
            </Link>
            <p>{quote.locator} · Passage {quote.passage_no} · {quote.kind === "full-text" ? "Full text supplied" : "Excerpt supplied"}</p>
          </li>)}
        </ul>
        {group.followUp && <div className="notice">
          <h4>Question to investigate</h4>
          <p>{synthesisQuestions[group.followUp]}</p>
          <p>This question reflects the passages reviewed. A wider literature search is needed to judge the gap.</p>
        </div>}
      </section>)}
    </>}
  </section>;
}
