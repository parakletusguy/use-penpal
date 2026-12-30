export const publicationNoticeLabels = {
  correction: "Correction notice",
  retraction: "Retraction notice",
  "partial-retraction": "Partial retraction notice",
  "expression-of-concern": "Expression of concern",
  withdrawal: "Withdrawal notice",
  reinstatement: "Reinstatement notice",
} as const;

export type PublicationNotice = {
  kind: keyof typeof publicationNoticeLabels;
  doi: string | null;
  date: string | null;
  origin: "publisher" | "retraction-watch" | null;
};

export type PublicationStatus = {
  crossref?: { checkedAt: string; notices: PublicationNotice[]; allUpdatesChecked?: true; truncated?: boolean };
  openAlex?: { checkedAt: string; retracted: boolean };
};

// Earlier results were limited to the first 30 updates, even if none were notices.
// Only a new Crossref response can establish that the full list was considered.
export function needsCrossrefRefresh(status?: PublicationStatus) {
  return Boolean(status?.crossref && status.crossref.allUpdatesChecked !== true);
}

export function summarizePublicationStatus(status?: PublicationStatus) {
  const kinds = new Set(status?.crossref?.notices.map((notice) => notice.kind));
  const notices = Object.entries(publicationNoticeLabels).filter(([kind]) =>
    kinds.has(kind as PublicationNotice["kind"])).map(([, label]): string => label);
  if (status?.openAlex?.retracted && !kinds.has("retraction")) notices.push("Retraction reported by OpenAlex");
  if (status?.crossref?.truncated) notices.push("Additional Crossref notices omitted");
  if (needsCrossrefRefresh(status)) notices.push("Recheck Crossref for missed notices");
  if (notices.length) return { warning: true, label: notices.join(" · ") };
  if (status?.crossref && status.openAlex) return { warning: false, label: "No publication alerts reported by Crossref or OpenAlex" };
  if (status?.crossref) return { warning: false, label: "No publication alerts reported by Crossref" };
  if (status?.openAlex) return { warning: false, label: "No retraction reported by OpenAlex" };
  return { warning: false, label: "Retraction status unknown" };
}
