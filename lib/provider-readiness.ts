import "server-only";
import { cache } from "react";
import { writer } from "@/lib/supabase";

// Share one read within a server render. Each new request checks the database
// again, including a form submitted from a previously rendered Billing page.
const readiness = cache(async () => {
  try {
    const { data, error } = await writer().rpc("read_research_provider_readiness", {})
      .abortSignal(AbortSignal.timeout(2500));
    if (!error && data !== null && typeof data === "object" && !Array.isArray(data)) {
      return { etta: data.etta === true, checkout: data.checkout === true };
    }
  } catch {
    // A missing migration, offline database or timeout cannot authorize dispatch.
  }
  return { etta: false, checkout: false };
});

export async function providerDatabaseReady(feature: "etta" | "checkout") {
  return (await readiness())[feature];
}
