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
