export const pilotConsentVersion = "trca-pilot-v1";
export const pilotCohorts = { "trca-january": "January cohort", "trca-february": "February cohort" } as const;

export type PilotEnrollment = {
  cohort: keyof typeof pilotCohorts;
  opensAt: string;
  closesAt: string;
  status: "upcoming" | "invited" | "participating" | "withdrawn" | "closed";
  consentedAt: string | null;
  rating: number | null;
  canRate: boolean;
};

export type PilotProject = { id: string; title: string };

export function practiceProject(projects: PilotProject[] | null, selection: string | null) {
  if (!projects) return null;
  if (selection === null) return projects.length === 1 ? projects[0] : null;
  return projects.find(({ id }) => id === selection) ?? null;
}

// The reporting window is 168 elapsed hours, even across a clock change.
export function pilotFirstWeekEnd(consentedAt: string, closesAt: string) {
  return new Date(Math.min(Date.parse(consentedAt) + 168 * 3_600_000, Date.parse(closesAt))).toISOString();
}
