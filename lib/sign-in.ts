import { benchmarkId } from "./benchmark-deployment.ts";

// A destination selects a screen, never an invitation or an account.
export function signInPath(destination: unknown) {
  return destination === "pilot" ? "/app/settings/pilot" : "/app";
}

// The server applies the pilot restriction to every sign-in path, regardless of destination.
export function registrationMode(value: string | undefined, activePilot: boolean, deployment?: string) {
  if (value !== undefined && value !== "open" && value !== "existing-only") return "invalid";
  // An isolated study defaults to returning accounts. Supabase must also enforce its own signup policy.
  if (activePilot || (value === undefined && benchmarkId(deployment))) return "existing-only";
  return value ?? "open";
}
