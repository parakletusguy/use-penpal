import { createHash } from "node:crypto";
import { auditCitations, toAuditSource, type DoiCheck } from "./citation-audit.ts";
import { citedClaimLocator, claimParagraph, markFootnotes, readClaimSpan, type ClaimAssessment, type PendingReassessment, type PriorClaim } from "./claims.ts";
import { checkManuscriptAlignment } from "./manuscript-alignment.ts";
import type { ResearchProfile } from "./research-profile.ts";
import type { ReviewClaim, ReviewFinding, ReviewLocation } from "./review-model.ts";
import type { Draft, SavedSource, StudyMode } from "./workflow.ts";

type Candidate = Omit<ReviewFinding, "key" | "claim"> & { claim?: ReviewClaim };
type Section = NonNullable<ReviewLocation["section"]>;
type Row = { number: number; text: string; section: Section | null; chapter: Section | null; sources: string[]; footnoteOffsets?: number[] };
const maxFindings = 100;
const order = { critical: 0, major: 1, suggestion: 2 };
const excerpt = (text: string) => text.length > 300 ? text.slice(0, 299).toWellFormed() + "…" : text;
const location = (row: Row, text = markFootnotes(row.text, row.footnoteOffsets ?? [])): ReviewLocation =>
  ({ section: row.section, paragraph: row.number, excerpt: excerpt(text.trim()) });
const norm = (text: string) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
// "Proved useful" or "proves to be difficult" describes how something turned out. It makes no causal claim.
const turnedOut = "(?:to\\s+be\\b|(?:(?:very|more|most|less|too|quite|\\w+ly)\\s+)?(?:useful|helpful|valuable|beneficial|effective|ineffective|"
  + "successful|unsuccessful|difficult|hard|harder|challenging|easy|easier|problematic|costly|popular|reliable|unreliable|feasible|"
  + "practical|impractical|impossible|possible|important|essential|necessary|unnecessary|crucial|decisive|influential|insufficient|"
  + "inadequate|better|worse|correct|incorrect|wrong|true|false)\\b)";
const overstatement = new RegExp("\\b(?:(?:prove[sd]?|(?:has|have|had|is|was|been)\\s+proven)\\s+(?:that|beyond|(?!" + turnedOut
  + ")[^.!?;\\n]{1,110}?\\b(?:cause[sd]?|led to|resulted in))|guarantees?\\s+(?:that|a|results?|success)|definitively\\s+(?:causes?|establishes?))\\b", "giu");
const qualifiedClaim = /\b(?:not(?:\s+(?:necessarily|by itself))?|never|cannot(?:\s+reliably)?|(?:can|doesn|didn|couldn)['’]t|no evidence to)\s+$/iu;
const externalEmpiricalClaim = /\b(?:stud(?:y|ies)|research|survey|trial)\b.{0,110}\b(?:found|reported|showed|demonstrated)\b.{0,110}\d/u;

function overstatesClaim(text: string) {
  const prose = text.replace(/"[^"\n]+"|“[^”\n]+”/gu, " ");
  for (const { index } of prose.matchAll(overstatement)) {
    if (!qualifiedClaim.test(prose.slice(Math.max(0, index - 80), index))) return true;
  }
  return false;
}

function manuscriptRows(document: Draft) {
  const rows: Row[] = [];
  const sections: Section[] = [];
  const sectionsWithTables = new Set<string>();
  let section: Section | null = null;
  let chapter: Section | null = null;
  for (const block of document.content) {
    if (block.type === "sectionHeading") {
      section = { id: block.attrs.id, title: block.attrs.title };
      if (block.attrs.level === 1) chapter = section;
      sections.push(section);
    } else if (block.type === "paragraph") {
      const nodes = block.content ?? [];
      const { text, footnoteOffsets } = claimParagraph(nodes);
      rows.push({ number: rows.length + 1, section, chapter, text, footnoteOffsets,
        sources: nodes.flatMap((node) => node.type === "citation" ? [node.attrs.sourceId] : []) });
    } else if (block.attrs.rows.some((row) => row.some((cell) => /[\p{L}\p{N}]/u.test(cell)))) {
      if (section) sectionsWithTables.add(section.id);
      if (chapter) sectionsWithTables.add(chapter.id);
    }
  }
  return { rows, sections, sectionsWithTables };
}

const causalLimit = /\b(?:cannot|can['’]t|(?:can|could|do|does|did)\s+not)\s+(?:establish|infer|demonstrate|identify|prove)\s+(?:causality|causation|(?:an?\s+|the\s+)?causal\s+(?:effects?|relationships?|links?))\b/iu;

function discussesLimitations(row: Row) {
  if (/\b(?:limitations?|study constraints?|limits? (?:the|our) (?:scope|findings|interpretation|generalizability))\b/iu.test(row.text)) return true;
  const title = row.section?.title ?? "";
  if (row.section?.id === "discussion" || /^discussion$/iu.test(title.trim())) {
    // A reference to earlier research alone does not qualify the current study.
    for (const sentence of row.text.trim().split(/(?<=[.!?])\s+/u)) {
      const subject = /^(?:(?:these|our)\s+(?:(?:simulated|synthetic|observational)\s+)?(?:data|results|observations|findings)|(?:this|our)\s+(?:study|design|analysis))\s+/iu.exec(sentence);
      if (subject && causalLimit.exec(sentence.slice(subject[0].length))?.index === 0) return true;
    }
  }
  if (!/\blimitations?\b/iu.test(title)) return false;
  // A combined ethics section can contain consent details alone. Require an explicit limit on inference there.
  return /\bethics\b/iu.test(title) ? causalLimit.test(row.text) : /[\p{L}\p{N}]/u.test(row.text);
}

function structure(rows: Row[], sections: Section[], sectionsWithTables: Set<string>, mode: StudyMode): Candidate[] {
  const intro = sections.find(({ id, title }) => id === "introduction" || /\bintroduction\b/iu.test(title));
  const methods = sections.find(({ id, title }) => id === "methods" || /^(?:research design|methodology|methods)$/iu.test(title));
  const results = sections.find(({ id }) => id === "results" || id === "synthesis");
  const theoretical = sections.some(({ id }) => id === "argument") && !methods;
  const findings: Candidate[] = [];
  const planned = [
    { target: intro, category: "structure", title: "Introduction needs text", fix: "State the research problem, objective, and contribution in the opening section." },
    ...(!theoretical ? [{ target: methods, category: "methods" as const, title: "Methods need text",
      fix: "Describe the research design, how data or sources were selected, and the analysis procedure." }] : []),
    ...(mode === "completed" && results ? [{ target: results, category: "structure" as const, title: "Results need text",
      fix: "Present the findings aligned to the research objectives in the results section." }] : []),
  ] as const;
  for (const { target, category, title, fix } of planned) {
    if (target && (sectionsWithTables.has(target.id) || rows.some((row) => (row.section?.id === target.id || row.chapter?.id === target.id)
      && /[\p{L}\p{N}]/u.test(row.text)))) continue;
    findings.push({ category, severity: "major", title, rationale: "The saved revision has no substantive text under this section.", fix,
      location: { paragraph: null, section: target ?? null } });
  }
  const limits = sections.find(({ id, title }) => id === "ethics" || /\blimitations?\b/iu.test(title));
  if (mode === "completed" && !rows.some(discussesLimitations)) {
    findings.push({ category: "limitations", severity: "major", title: "Limitations need a discussion",
      rationale: "The saved revision has no clearly identified discussion of study limitations.",
      fix: "Explain the limits of the design, data, and interpretation in the context of this study.",
      location: { paragraph: null, section: limits ?? sections.find(({ id }) => id === "discussion") ?? null } });
  }
  return findings;
}

const factLine = /^\s*(objective(?:\s+\d{1,3})?|research design|study design|data collection (?:period|start date|end date)|finding(?:\s+\d{1,3})?|(?:key\s+)?term|variable)\s*[:–—]\s*(\S.*?)\s*$/iu;
// Compare explicit records only. A standalone “N − 1” may be arithmetic, not a sample count.
const studyLine = /^\s*((?:(?:planned|analysed|analyzed)\s+)?(?:(?:total\s+)?sample size|n(?=\s*[:=])|(?:(?:research|analysis|statistical)\s+)?method|method of analysis))\s*[:=–—]\s*(\S.*?)\s*$/iu;
const namedDefinition = /^(.{1,100}?)\s+(?:[–—=-])\s+(.+)$/u;
function crossChapter(rows: Row[]): Candidate[] {
  type Entry = { value: string; row: Row; line: string };
  // A single chapter can give two different figures for the same label.
  // Keep two distinct examples so a later match cannot hide the other one.
  const recorded = new Map<string, Entry[]>();
  const findings: Candidate[] = [];
  for (const row of rows) {
    if (!row.chapter || ["references", "appendices"].includes(row.chapter.id)) continue;
    for (const line of row.text.split("\n")) {
      const match = studyLine.exec(line) ?? factLine.exec(line);
      if (!match) continue;
      // Keep planned and analysed records separate, including when only one label is qualified.
      let label = norm(match[1]).replace(/^analyzed /u, "analysed ");
      const raw = match[2];
      let value = norm(raw);
      if (/\b(?:n|sample size)$/u.test(label)) {
        const count = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\s+(?:participants|respondents|observations|records|cases))?\.?$/iu.exec(raw);
        if (!count) continue;
        label = label.replace(/\b(?:n|total sample size)$/u, "sample size");
        value = count[1].replace(/,/g, "");
      } else if (/\bmethod(?: of analysis)?$/u.test(label)) {
        label = label.replace(/\b(?:statistical method|method of analysis)$/u, "analysis method");
        value = value.replace(/\.$/u, "");
      } else if (label === "study design") label = "research design";
      else if (label === "term" || label === "key term" || label === "variable") {
        const definition = namedDefinition.exec(raw);
        if (!definition) continue;
        label = (label === "variable" ? "variable " : "term ") + norm(definition[1]);
        value = norm(definition[2]);
      }
      const examples = recorded.get(label) ?? [];
      const chapter = row.chapter.id;
      const previous = examples.find(entry => entry.row.chapter?.id !== chapter && entry.value !== value);
      if (examples.length < 2 && !examples.some(entry => entry.value === value)) {
        examples.push({ value, row, line });
        recorded.set(label, examples);
      }
      if (previous) {
        const name = label[0].toUpperCase() + label.slice(1);
        findings.push({ category: "consistency", severity: "major", title: name + " differs across chapters",
          rationale: "These chapters record different values or wording under the same label.",
          fix: "Reconcile the two records or label the intended differences, such as planned and analysed samples.",
          location: location(row, line), earlier: location(previous.row, previous.line) });
      }
    }
  }
  return findings;
}

function internalOverlap(rows: Row[]) {
  const findings: Candidate[] = [];
  const window = 12;
  let scanned = 0;
  type Match = { row: Row; words: RegExpMatchArray[]; start: number };
  const seen = new Map<string, Match>();
  for (const row of rows) {
    if (!row.chapter || ["references", "appendices"].includes(row.chapter.id)) continue;
    const words = [...row.text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
    scanned += words.length;
    if (scanned > 30_000 || findings.length >= 20) return { findings, limited: true };
    const tokens = words.map((item) => norm(item[0]));
    for (let start = 0; start + window <= tokens.length; start++) {
      const key = tokens.slice(start, start + window).join(" ");
      const first = seen.get(key);
      if (!first) { seen.set(key, { row, words, start }); continue; }
      if (first.row.chapter?.id === row.chapter.id) continue;
      const span = (items: RegExpMatchArray[], index: number, text: string) => {
        const end = items[index + window - 1];
        return text.slice(items[index].index, end.index! + end[0].length);
      };
      findings.push({ category: "overlap", severity: "suggestion", title: "Matching text across chapters",
        rationale: "These manuscript passages share the same sequence of words.",
        fix: "Check whether the repetition is useful, then consolidate or cross-reference the passages if appropriate.",
        location: location(row, span(words, start, row.text)), earlier: location(first.row, span(first.words, first.start, first.row.text)) });
      break;
    }
  }
  return { findings, limited: false };
}

type ClaimHistory = { version: number; earlier: PriorClaim[]; rechecks: PriorClaim[]; pending?: PendingReassessment[] };

function earlierWarnings(document: Draft, rows: Row[], sources: Map<string, SavedSource>,
  current: ClaimAssessment[], history: ClaimHistory): Candidate[] {
  if (!history.earlier.length) return [];
  const locateCited = citedClaimLocator(document);
  const reported = new Set<string>();
  const warnings: Candidate[] = [];
  for (const check of history.earlier) {
    if (check.reviewer_status !== "unsupported" || check.draft_version >= history.version) continue;
    const { id, review_version, source_id, text_id, passage_no, evidence_access } = check;
    // Only a later human decision about this exact evidence replaces the warning.
    const superseded = (other: PriorClaim) => other.draft_version > check.draft_version
      && other.draft_version <= history.version && other.claim === check.claim && other.source_id === source_id
      && (other.reviewer_status === "supported" || (other.draft_version === history.version && other.reviewer_status === "unsupported"))
      && other.text_id === text_id && other.passage_no === passage_no && other.evidence_access === evidence_access;
    if (current.some(superseded) || history.rechecks.some(superseded)) continue;
    const evidence = JSON.stringify([source_id, text_id, passage_no, evidence_access, check.claim]);
    if (reported.has(evidence)) continue;
    const match = locateCited(check);
    if (!match) continue;
    reported.add(evidence);
    const { paragraph, from, to } = match.span;
    const source = sources.get(source_id);
    warnings.push({ category: "evidence", severity: "critical", title: "Recheck an earlier unsupported claim",
      rationale: "A reviewer marked this wording unsupported in revision " + (check.draft_version + 1) +
        (match.count === 1 ? ". It still appears once in a paragraph citing the same source."
          : ". It appears " + match.count + " times in text citing the same source. The first match is shown. Review each occurrence.") +
        " The earlier review applies only to that revision.",
      fix: "Check this wording against the evidence again in Write, revise the claim or replace the citation.",
      claim: { id, review_version, source_id, span_start: from, span_end: to, text_id, passage_no, evidence_access },
      location: location(rows[paragraph], check.claim), ...(source ? { source: { id: source.id, title: source.title } } : {}) });
  }
  return warnings;
}

export function reviewManuscript(document: Draft, profile: ResearchProfile, mode: StudyMode,
  sources: SavedSource[], doiChecks: DoiCheck[], claims: ClaimAssessment[], results: Candidate[] = [], history?: ClaimHistory) {
  const { rows, sections, sectionsWithTables } = manuscriptRows(document);
  const findings: Candidate[] = structure(rows, sections, sectionsWithTables, mode);
  findings.push(...results);
  const alignment = checkManuscriptAlignment(document, profile, mode);
  for (const finding of alignment.findings) findings.push({ category: finding.kind === "tense" ? "methods" : "consistency", severity: "major",
    title: finding.title, rationale: finding.message + (finding.profileText ? " Recorded wording: " + finding.profileText : ""),
    fix: "Review the flagged wording alongside the saved research profile and edit the draft where needed.",
    location: { section: finding.section, paragraph: finding.paragraph, excerpt: finding.excerpt } });
  findings.push(...crossChapter(rows));
  for (const row of rows) {
    if (!row.chapter || ["references", "appendices"].includes(row.chapter.id)) continue;
    if (overstatesClaim(row.text)) findings.push({ category: "argument", severity: "major", title: "Claim strength needs review",
      rationale: "This passage uses wording that implies certainty or causation.",
      fix: "Check the study design and evidence. State the strength and scope that they support.", location: location(row) });
    if (row.chapter.id === "literature" && !row.sources.length && externalEmpiricalClaim.test(row.text.toLowerCase())) {
      findings.push({ category: "evidence", severity: "major", title: "Reported result has no citation",
        rationale: "This literature passage reports a numerical finding without a project citation in the paragraph.",
        fix: "Link a source that supports the figure and check that its population and units match.", location: location(row) });
    }
  }
  const byId = new Map(sources.map((source) => [source.id, source]));
  const publicationEvidence = new Map<Candidate, string>();
  for (const issue of auditCitations(document, sources.map(toAuditSource), doiChecks)) {
    if (issue.kind === "unused") continue;
    const saved = issue.source ? byId.get(issue.source.id) : undefined;
    const retracted = issue.kind === "publication-status" && (saved?.publicationStatus?.openAlex?.retracted
      || saved?.publicationStatus?.crossref?.notices.some(({ kind }) => kind === "retraction"));
    const row = issue.location ? rows[issue.location.paragraph] : rows.find(({ sources }) => issue.source && sources.includes(issue.source.id));
    const finding: Candidate = { category: "citations", severity: issue.severity === "needs-source" || retracted ? "critical" : "major",
      title: issue.title, rationale: issue.detail, fix: issue.fix, ...(row ? { location: location(row) } : {}),
      ...(issue.source ? { source: { id: issue.source.id, title: issue.source.title } } : {}) };
    if (issue.kind === "publication-status" && saved) {
      // Labels summarize kinds. A second correction can leave the text unchanged.
      // Bind the decision to the notices without exposing their details in Review.
      const { crossref, openAlex } = saved.publicationStatus ?? {};
      const notices = crossref?.notices.map(({ kind, doi, date, origin }) => JSON.stringify([kind, doi, date, origin])).sort();
      // Ignore refresh time unless omitted notices prevent comparing the full set.
      publicationEvidence.set(finding, JSON.stringify([saved.doi, saved.workId, notices,
        crossref?.truncated ? crossref.checkedAt : null, openAlex?.retracted === true]));
    }
    findings.push(finding);
  }
  const validatedChecks: ClaimAssessment[] = [];
  for (const claim of claims) {
    const row = rows[claim.paragraph_no];
    const span = readClaimSpan(document, { paragraph: claim.paragraph_no, from: claim.span_start, to: claim.span_end });
    if (!row || !span || span.text !== claim.claim || !span.sources.includes(claim.source_id)) continue;
    validatedChecks.push(claim);
    const status = claim.reviewer_status ?? claim.status;
    if (status !== "unsupported" && status !== "partial") continue;
    // Different evidence can yield identical messages. Bind a decision to this exact assessment and review.
    const { id, review_version, source_id, span_start, span_end, text_id, passage_no, evidence_access } = claim;
    const source = byId.get(source_id);
    findings.push({ category: "evidence", severity: claim.reviewer_status === "unsupported" ? "critical" : "major",
      title: status === "unsupported" ? "Claim needs supporting evidence" : "Evidence supports part of the claim",
      rationale: claim.reviewer_note ?? claim.rationale, fix: "Revise the claim to the scope of the evidence or choose a source that supports it.",
      claim: { id, review_version, source_id, span_start, span_end, text_id, passage_no, evidence_access },
      location: location(row, claim.claim), ...(source ? { source: { id: source.id, title: source.title } } : {}) });
  }
  for (const item of history?.pending ?? []) {
    const source = byId.get(item.source_id);
    const row = rows[item.paragraph_no];
    findings.push({ category: "evidence", severity: "critical", reassessment: true,
      reassessmentSpan: { from: item.span_start, to: item.span_end },
      title: "Reassess this claim after evidence removal",
      rationale: "Evidence used for this claim was deleted. This wording still cites the same source.",
      fix: "In Write, recheck the claim against a saved passage or abstract." +
        (item.requires_reviewer ? " Review the new check and confirm support." : "") +
        " You can also revise the claim or replace the citation.",
      ...(row ? { location: location(row, item.claim) } : {}),
      ...(source ? { source: { id: source.id, title: source.title } } : {}) });
  }
  if (history) findings.push(...earlierWarnings(document, rows, byId, validatedChecks, history));
  const overlap = internalOverlap(rows);
  findings.push(...overlap.findings);
  const unique = new Map<string, Candidate & { key: string }>();
  for (const finding of findings) {
    const key = createHash("sha256").update(JSON.stringify(finding)).update(publicationEvidence.get(finding) ?? "").digest("hex");
    unique.set(key, { ...finding, key });
  }
  const ordered = [...unique.values()].sort((a, b) => order[a.severity] - order[b.severity]
    || (a.location?.paragraph ?? 0) - (b.location?.paragraph ?? 0) || a.key.localeCompare(b.key));
  // Number checks after hashing so a reordered list cannot invalidate a saved decision.
  let ordinal = 0;
  const visible: ReviewFinding[] = ordered.slice(0, maxFindings).map(({ claim, ...finding }) =>
    claim ? { ...finding, claim: { ...claim, ordinal: ++ordinal } } : finding);
  return { findings: visible, limited: ordered.length > maxFindings || overlap.limited || alignment.limited };
}
