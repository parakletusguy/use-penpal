import { normalizeDoi } from "./providers.ts";

export async function checkDoiLink(value: string, signal?: AbortSignal): Promise<"available" | "missing" | "unavailable"> {
  const doi = normalizeDoi(value);
  if (!doi) return "unavailable";
  const url = "https://doi.org/" + doi.split("/").map(encodeURIComponent).join("/");
  const timeout = AbortSignal.timeout(4000);
  try {
    const response = await fetch(url, {
      method: "HEAD", redirect: "manual", cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if ([404, 410].includes(response.status)) return "missing";
    if (response.ok) return "available";
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (location && /^https?:\/\//i.test(location)) return "available";
    }
  } catch { /* No definitive resolver result. */ }
  return "unavailable";
}
