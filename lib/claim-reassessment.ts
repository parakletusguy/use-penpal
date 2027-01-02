import { citedClaimLocator, indexClaimParagraphs, locateClaim, readClaimSelection,
  type ClaimAssessment, type ClaimSpan, type PendingReassessment } from "./claims.ts";
import type { Draft } from "./workflow.ts";

export type RemovalMarker = Omit<PendingReassessment, "claim">;

function sameSpan(a: ClaimSpan, b: ClaimSpan) {
  return a.paragraph === b.paragraph && a.from === b.from && a.to === b.to;
}

// A fresh check must have observed this removal before its provider request.
// Never resolve on the strength of a timestamp, an unrelated review or a matching sentence elsewhere.
export function reassessmentIndex(draft: Draft, version: number, assessments: ClaimAssessment[]) {
  const paragraphs = indexClaimParagraphs(draft);
  const locate = citedClaimLocator(draft);
  const replacements = new Map<string, { assessment: ClaimAssessment; span: ClaimSpan }[]>();
  for (const assessment of assessments) {
    if (!assessment.reassesses?.length || assessment.draft_version !== version ||
        assessment.evidence_access === "metadata-only" ||
        (assessment.reviewer_status ?? assessment.status) !== "supported") continue;
    const match = locateClaim(paragraphs, assessment, version);
    if (!match?.cited) continue;
    for (const id of assessment.reassesses) {
      const checks = replacements.get(id) ?? [];
      checks.push({ assessment, span: match.span });
      replacements.set(id, checks);
    }
  }

  return (marker: RemovalMarker, original: Draft): PendingReassessment[] => {
    const selected = readClaimSelection(original, {
      paragraph: marker.paragraph_no, from: marker.span_start, to: marker.span_end,
    });
    if (!selected?.sources.includes(marker.source_id)) throw new Error("The original claim could not be located.");
    const pending: PendingReassessment[] = [];
    const consider = (span: ClaimSpan) => {
      // Only a check of the exact current text can satisfy this requirement.
      const claim = paragraphs[span.paragraph].text.slice(span.from, span.to);
      const resolved = replacements.get(marker.id)?.some(({ assessment, span: checked }) =>
        assessment.source_id === marker.source_id && assessment.claim === claim && sameSpan(checked, span)
        && (!marker.requires_reviewer || assessment.reviewer_status === "supported"));
      if (!resolved) pending.push({ id: marker.id, source_id: marker.source_id, requires_reviewer: marker.requires_reviewer,
        draft_version: version, paragraph_no: span.paragraph, span_start: span.from, span_end: span.to, claim });
    };
    if (marker.draft_version === version) {
      const match = locateClaim(paragraphs, { ...marker, claim: selected.text }, version);
      if (!match?.cited) throw new Error("The affected claim could not be located.");
      consider(match.span);
    } else {
      // A restore or move can change both the position and the number of occurrences.
      locate({ claim: selected.text, source_id: marker.source_id }, consider, selected.context);
    }
    return pending;
  };
}

function locationKey(source: string, paragraph: number, from: number, to: number) {
  return [source, paragraph, from, to].join(":");
}
function pendingKey(item: PendingReassessment) {
  return locationKey(item.source_id, item.paragraph_no, item.span_start, item.span_end);
}

// Send one actionable item per occurrence even if several checks lost their evidence.
// The server still binds each replacement to every applicable removal.
export function groupReassessments(items: PendingReassessment[]) {
  const groups = new Map<string, PendingReassessment>();
  for (const item of items) {
    const key = pendingKey(item);
    const prior = groups.get(key);
    if (!prior || (!prior.requires_reviewer && item.requires_reviewer)) groups.set(key, item);
  }
  return [...groups.values()];
}

export type RequiredCheck = PendingReassessment & { reviewId?: string };

// A researcher who leaves before confirming a replacement can resume it without
// another provider request. This shortcut never clears a removal or decides support.
export function savedClaimPanel(draft: Draft, version: number, recent: ClaimAssessment[],
  current: ClaimAssessment[], pending: PendingReassessment[]) {
  const reassessments: RequiredCheck[] = groupReassessments(pending).map(item => ({ ...item }));
  if (!reassessments.some(item => item.requires_reviewer)) return { assessments: recent, reassessments };
  const needed = new Map<string, Set<string>>();
  for (const item of pending) {
    const key = pendingKey(item);
    const ids = needed.get(key) ?? new Set<string>();
    ids.add(item.id);
    needed.set(key, ids);
  }

  const paragraphs = indexClaimParagraphs(draft);
  const candidates = new Map<string, ClaimAssessment>();
  // The current revision is read newest first. Never skip a human decision to
  // suggest an older model result for the same occurrence.
  for (const check of current) {
    if (check.draft_version !== version || !check.reassesses?.length || check.evidence_access === "metadata-only") continue;
    const match = locateClaim(paragraphs, check, version);
    if (!match?.cited) continue;
    const { paragraph, from, to } = match.span;
    const key = locationKey(check.source_id, paragraph, from, to);
    const ids = needed.get(key);
    if (!ids || candidates.has(key) || !Array.from(ids).every(id => check.reassesses?.includes(id))) continue;
    candidates.set(key, check);
  }
  const displayed = new Map(recent.map(check => [check.id, check]));
  for (const item of reassessments) {
    if (!item.requires_reviewer || item.draft_version !== version) continue;
    const check = candidates.get(pendingKey(item));
    if (!check || check.claim !== item.claim || check.reviewer_status !== null || check.review_version !== 0) continue;
    const existing = displayed.get(check.id);
    if (existing && existing.review_version !== check.review_version) continue;
    // Include a waiting replacement even if it is outside the 50 recent checks.
    displayed.set(check.id, check);
    item.reviewId = check.id;
  }
  return { assessments: [...displayed.values()], reassessments };
}
