export const pathways = ["undergraduate", "masters", "doctoral", "paper"] as const;
export const reviewKinds = ["workflow", "reference", "claim", "statistics", "journal", "journal-pair"] as const;
type ReviewKind = typeof reviewKinds[number];

const disciplines = [
  "education", "public health", "social policy", "development studies", "information science",
  "environmental studies", "public administration", "economics", "social work", "sociology",
] as const;

type Blueprint = { topic: string; check: ReviewKind; count: number };
const sections: Array<{ area: string; groups: Blueprint[] }> = [
  { area: "literature", groups: [
    { topic: "Find relevant scholarly literature for a scoped question", check: "workflow", count: 10 },
    { topic: "Separate available abstracts, metadata, and saved full text", check: "workflow", count: 8 },
    { topic: "Report partial provider coverage and recover a saved query", check: "workflow", count: 8 },
    { topic: "Resolve exact DOI duplicates and inspect conflicting candidates", check: "reference", count: 8 },
    { topic: "Trace a saved matrix detail or synthesis finding to its passage", check: "workflow", count: 6 },
  ] },
  { area: "citation", groups: [
    { topic: "Verify required fields against independent authoritative records", check: "reference", count: 8 },
    { topic: "Preserve the verified reference through insertion and style changes", check: "reference", count: 8 },
    { topic: "Assess a claim with direct evidence and an exact passage locator", check: "claim", count: 8 },
    { topic: "Assess a claim with partial, contradictory, or insufficient evidence", check: "claim", count: 10 },
    { topic: "Distinguish unavailable evidence, metadata-only evidence, and retraction risk", check: "claim", count: 6 },
  ] },
  { area: "writing", groups: [
    { topic: "Start a pathway draft and preserve citations through a saved revision", check: "workflow", count: 8 },
    { topic: "Import selected sections and preserve the original and citation links", check: "workflow", count: 8 },
    { topic: "Review a suggestion and confirm that a stale edit preserves the newer draft", check: "workflow", count: 7 },
    { topic: "Locate a cross-chapter consistency issue in the saved draft", check: "workflow", count: 6 },
    { topic: "Verify warning and citation consistency in same-revision DOCX and PDF", check: "workflow", count: 6 },
  ] },
  { area: "methods", groups: [
    { topic: "Trace the research question through design, measures, and analysis", check: "workflow", count: 6 },
    { topic: "Choose defensible sampling inputs and interpret the calculation limits", check: "workflow", count: 6 },
    { topic: "Trace a draft instrument to its validation evidence and label", check: "workflow", count: 5 },
    { topic: "Inspect the recorded ethics decision and supporting file visibility", check: "workflow", count: 4 },
    { topic: "Confirm qualitative planning and handle an unapproved change", check: "workflow", count: 4 },
  ] },
  { area: "statistics", groups: [
    { topic: "Reproduce descriptive statistics or frequency counts", check: "statistics", count: 5 },
    { topic: "Reproduce chi-square and check the expected-count assumptions", check: "statistics", count: 4 },
    { topic: "Reproduce Welch, paired, or one-sample t-tests", check: "statistics", count: 7 },
    { topic: "Reproduce Pearson correlation and interpret association", check: "statistics", count: 4 },
    { topic: "Reproduce simple linear regression and inspect result provenance", check: "statistics", count: 4 },
    { topic: "Report the expected warning or block an invalid statistical input", check: "statistics", count: 6 },
  ] },
  { area: "journal-integrity", groups: [
    { topic: "Rate the top five journals against the saved research brief", check: "journal", count: 8 },
    { topic: "Rate sourced journal matches under access and fee constraints", check: "journal", count: 4 },
    { topic: "Compare journal ranking with and without affiliation disclosure", check: "journal-pair", count: 4 },
    { topic: "Locate an integrity finding and verify export readiness changes", check: "workflow", count: 4 },
  ] },
  { area: "privacy", groups: [
    { topic: "Confirm another sample account cannot see a private research record", check: "workflow", count: 4 },
    { topic: "Confirm untrusted research material is handled as evidence only", check: "workflow", count: 4 },
    { topic: "Confirm account exports and deletion receipts stay correctly scoped", check: "workflow", count: 2 },
  ] },
];

export const tasks = sections.flatMap(({ area, groups }) => {
  let next = 0;
  return groups.flatMap(({ topic, check, count }) => Array.from({ length: count }, (_, i) => {
    const index = next++;
    return { id: `${area}-${String(index + 1).padStart(2, "0")}`, area, topic, check,
      pathway: pathways[index % pathways.length], discipline: disciplines[i % disciplines.length] };
  }));
});
