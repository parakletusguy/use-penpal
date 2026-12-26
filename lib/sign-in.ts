// A destination selects a screen, never an invitation or an account.
export function signInPath(destination: unknown) {
  return destination === "pilot" ? "/app/settings/pilot" : "/app";
}

// The server applies the pilot restriction to every sign-in path, regardless of destination.
export function registrationMode(value: string | undefined, activePilot: boolean) {
  if (value !== undefined && value !== "open" && value !== "existing-only") return "invalid";
  return activePilot || value === "existing-only" ? "existing-only" : "open";
}
