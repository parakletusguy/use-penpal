import type { PilotEnrollment } from "./pilot-consent.ts";

type Decision = { action: "join" | "withdraw" } | { action: "rate"; rating: number };

export async function confirmPilotDecision(
  decision: Decision,
  save: () => PromiseLike<{ data: unknown; error: unknown }>,
  read: () => Promise<PilotEnrollment | null>,
) {
  try {
    const { data, error } = await save();
    if (!error && data === "saved") return "saved";
    if (!error && (data === "unavailable" || data === "not-invited")) return "unavailable";
  } catch {
    // The write may already have committed. Never send it again to find out.
  }

  const current = await read().catch(() => null);
  if (!current?.consentedAt) return "uncertain";
  if (decision.action === "withdraw") return current.status === "withdrawn" ? "saved" : "uncertain";
  if (current.status !== "participating") return "uncertain";
  if (decision.action === "rate" && current.rating !== decision.rating) return "uncertain";
  return "saved";
}
