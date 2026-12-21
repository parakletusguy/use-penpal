// A destination selects a screen, never an invitation or an account.
export function signInPath(destination: unknown) {
  return destination === "pilot" ? "/app/settings/pilot" : "/app";
}

export function registrationMode(value: string | undefined) {
  if (value === undefined || value === "open") return "open";
  if (value === "existing-only") return value;
  return "invalid";
}
