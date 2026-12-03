import type { EvidenceHit, EvidenceResult } from "./workflow.ts";

export function rankEvidence(keywords: EvidenceResult[], meaning: EvidenceResult[]): EvidenceHit[] {
  const hits = new Map<string, { hit: EvidenceHit; score: number }>();
  for (const [match, results] of [["keyword", keywords], ["meaning", meaning]] as const) {
    for (const [rank, passage] of results.entries()) {
      const key = passage.text_id + ":" + passage.passage_no;
      const score = 1 / (60 + rank + 1);
      const previous = hits.get(key);
      hits.set(key, previous
        ? { hit: { ...previous.hit, match: "both" }, score: previous.score + score }
        : { hit: { ...passage, match }, score });
    }
  }
  return [...hits.values()].sort((left, right) => right.score - left.score).slice(0, 20).map(({ hit }) => hit);
}
