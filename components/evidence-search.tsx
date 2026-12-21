"use client";

import { useEttaUsage } from "@/components/etta-usage";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Search } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { evidenceQuery, passagePath, type EvidenceHit, type MeaningCoverage } from "@/lib/workflow";
import { EvidenceSynthesis } from "@/components/evidence-synthesis";

const coverageText: Record<MeaningCoverage, string> = {
  off: "",
  complete: "Searched by keyword and meaning.",
  partial: "Meaning search covered some of the attached passages. Search again to index more. Keyword search covered all attached text.",
  unavailable: "Meaning search is unavailable. Showing keyword results.",
  limited: "Meaning search is temporarily limited. Showing keyword results.",
};
const matchLabel: Record<EvidenceHit["match"], string> = {
  keyword: "Keyword match", meaning: "Meaning match", both: "Keyword and meaning match",
};

export function EvidenceSearch({ projectId, meaningAvailable, synthesisAvailable }: {
  projectId: string; meaningAvailable: boolean; synthesisAvailable: boolean;
}) {
  const [query, setQuery] = useState("");
  const [includeMeaning, setIncludeMeaning] = useState(false);
  const [result, setResult] = useState<{ query: string; passages: EvidenceHit[]; coverage: MeaningCoverage } | null>(null);
  const [usage, recordUsage] = useEttaUsage();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    const parsed = evidenceQuery.safeParse(query);
    if (!parsed.success) {
      setError("Enter 2–220 characters to search.");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError("");
    try {
      const { results, meaningCoverage } = await requestJson<{ results: EvidenceHit[]; meaningCoverage: MeaningCoverage }>(
        "/api/projects/" + projectId + "/evidence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: parsed.data, includeMeaning }),
        signal: controller.signal,
      }, recordUsage);
      if (!controller.signal.aborted) setResult({ query: parsed.data, passages: results, coverage: meaningCoverage });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not find passages.");
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <section aria-label="Search evidence">
    <form className="search-form" onSubmit={(event) => void search(event)}>
      <label className="search-field">
        <Search aria-hidden="true" size={20} /><span className="sr-only">Search attached source text</span>
        <input type="search" placeholder="Enter keywords" value={query} required minLength={2} maxLength={220}
          onChange={(event) => { setQuery(event.target.value); setIncludeMeaning(false); setError(""); }} />
      </label>
      <button type="submit" className="button primary" disabled={pending}>
        {pending ? "Searching…" : "Search evidence"}
      </button>
      {meaningAvailable && <>
        <label className="check search-permission">
          <input type="checkbox" checked={includeMeaning} onChange={(event) => setIncludeMeaning(event.target.checked)} />
          <span>Include matches by meaning</span>
        </label>
        <p className="search-permission">This sends your search and newly indexed passages from this project to OpenAI.</p>
      </>}
    </form>
    {usage}
    {error && <p className="notice warning" role="alert">{error}</p>}
    {pending && <p role="status">Searching attached text…</p>}
    {result && <>
      {result.coverage !== "off" && <p role="status" className={"notice" + (result.coverage === "complete" ? "" : " warning")}>
        {coverageText[result.coverage]}
      </p>}
      <p className="result-count" role="status">
        {result.passages.length ? result.passages.length + (result.passages.length === 1 ? " passage" : " passages")
          : "No matching passages"} for <strong>{result.query}</strong>
      </p>
      {!result.passages.length && <p>Try different keywords or attach text to a saved source.</p>}
      {synthesisAvailable && result.passages.length > 0 && <EvidenceSynthesis
        key={JSON.stringify([result.query, result.passages.map(({ text_id, passage_no }) => [text_id, passage_no])])}
        projectId={projectId} query={result.query} passages={result.passages} />}
      <ul className="evidence-results">
        {result.passages.map((passage) => <li className="panel detail-panel evidence-result" key={passage.text_id + ":" + passage.passage_no}>
          <h3>{passage.title}</h3>
          <p>{passage.locator} · Passage {passage.passage_no}</p>
          <div className="badges">
            <span className="badge teal">{passage.kind === "full-text" ? "Full text supplied" : "Excerpt supplied"}</span>
            {result.coverage !== "off" && <span className="badge neutral">{matchLabel[passage.match]}</span>}
          </div>
          <blockquote className="supplied-text-body">{passage.body}</blockquote>
          <Link className="inline-link" href={passagePath(projectId, passage)}>
            Open passage in source <ArrowRight size={16} aria-hidden="true" />
            <span className="sr-only"> {passage.title}, {passage.locator}, passage {passage.passage_no}</span>
          </Link>
        </li>)}
      </ul>
    </>}
  </section>;
}
