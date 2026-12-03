"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Search } from "lucide-react";
import { requestJson } from "@/lib/api-client";
import { evidenceQuery, passagePath, type EvidenceResult } from "@/lib/workflow";

export function EvidenceSearch({ projectId }: { projectId: string }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; passages: EvidenceResult[] } | null>(null);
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
      const { results } = await requestJson<{ results: EvidenceResult[] }>("/api/projects/" + projectId + "/evidence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: parsed.data }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setResult({ query: parsed.data, passages: results });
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
          onChange={(event) => { setQuery(event.target.value); setError(""); }} />
      </label>
      <button type="submit" className="button primary" disabled={pending}>
        {pending ? "Searching…" : "Search evidence"}
      </button>
    </form>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {pending && <p role="status">Searching attached text…</p>}
    {result && <>
      <p className="result-count" role="status">
        {result.passages.length ? result.passages.length + (result.passages.length === 1 ? " passage" : " passages")
          : "No matching passages"} for <strong>{result.query}</strong>.
      </p>
      {!result.passages.length && <p>Try different keywords or attach text to a saved source.</p>}
      <ul className="evidence-results">
        {result.passages.map((passage) => <li className="panel detail-panel evidence-result" key={passage.text_id + ":" + passage.passage_no}>
          <h3>{passage.title}</h3>
          <p>{passage.locator} · Passage {passage.passage_no}</p>
          <span className="badge teal">{passage.kind === "full-text" ? "Full text supplied" : "Excerpt supplied"}</span>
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
