// Mirrors reserve_research_evidence_search. The database still decides each reservation atomically.
export const dailyModelAttempts = 60;
export const modelPauseSeconds = 10;
export const usageWarningRatio = 0.85;
export const allowanceLimits = ["day", "month", "attempts"] as const;
export type AllowanceLimit = typeof allowanceLimits[number];
export type TokenWindow = { limit: number; reported: number; reserved: number; unconfirmed: number };
type Usage = { day: TokenWindow; month: TokenWindow; evidenceAttempts: number };

export function availableTokens(window: TokenWindow) {
  return Math.max(0, window.limit - window.reported - window.reserved - window.unconfirmed);
}

export function requestAllowance(usage: Usage, estimate: number) {
  if (!Number.isSafeInteger(estimate) || estimate < 1) throw new Error("Invalid reservation estimate.");
  const day = availableTokens(usage.day);
  const month = availableTokens(usage.month);
  const attempts = Math.max(0, dailyModelAttempts - usage.evidenceAttempts);
  const blocked: AllowanceLimit | null = month < estimate ? "month" : attempts === 0 ? "attempts" : day < estimate ? "day" : null;
  const near = (left: number, max: number) => (max - left) / max >= usageWarningRatio;
  const warning: AllowanceLimit | null = blocked ? null :
    near(month - estimate, usage.month.limit) ? "month" : near(day - estimate, usage.day.limit) ? "day" :
    near(attempts - 1, dailyModelAttempts) ? "attempts" : null;
  return { day, month, attempts, blocked, warning };
}
export type RequestAllowance = ReturnType<typeof requestAllowance>;
export type ModelQuote = { estimate: number; allowance: RequestAllowance | null };
