import { getSession, writer } from "@/lib/supabase";
import { readPilotEnrollment } from "@/lib/pilot";
import { readAccountBilling } from "@/lib/billing";
import { providerDatabaseReady } from "@/lib/provider-readiness";
import { approvedCheckout, matchesReceiver, paystackApi, startCheckout, testSettings } from "@/lib/paystack";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { checkoutOffer, latestPaidTrial, pendingCheckout } from "@/lib/paystack-trials";
import { inspectTrial } from "@/lib/paystack-subscription";

export const maxDuration = 60;
class DuplicateCheckout extends Error {}
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const unavailable = () => new Response("Test checkout unavailable.", { status: 404, headers });

export async function POST(request: Request) {
  const config = testSettings(process.env);
  if (!config?.canStart) return unavailable();
  if (request.headers.get("origin") !== config.origin || !matchesReceiver(request, config.origin) ||
      request.headers.get("sec-fetch-site") === "cross-site") {
    return new Response("Open Billing in PenPal.", { status: 403, headers });
  }
  try {
    const session = await getSession();
    if (!session) return new Response("Sign in to PenPal.", { status: 401, headers });
    if (session.id !== config.owner) return unavailable();
    if (await readPilotEnrollment(session.id)) {
      return new Response("Pilot participation is free.", { status: 403, headers });
    }
    if ((await readAccountBilling(session.id))?.accessUntil) {
      return new Response("Researcher access is already active.", { status: 409, headers });
    }
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") {
      return new Response("Use the form in Billing.", { status: 415, headers });
    }
    const bytes = await readBoundedUpload(request, 512);
    if (!bytes) return new Response("Use the form in Billing.", { status: 413, headers });
    const form = new URLSearchParams(bytes.toString("utf8"));
    const previous = await latestPaidTrial(config, session.id);
    if (!approvedCheckout(config, previous)) return unavailable();
    if (form.size !== 1 || form.get("offer") !== checkoutOffer(config, previous?.id)) {
      return new Response("This test offer changed. Refresh Billing first.", { status: 409, headers });
    }
    if (await pendingCheckout(config, session.id, previous?.id)) throw new DuplicateCheckout();
    if (!await providerDatabaseReady("checkout")) {
      return new Response("Test checkout is paused until the billing records are ready.", { status: 503, headers });
    }
    const api = paystackApi(config);
    if (previous) {
      if (previous.reference === "pp-" + config.checkoutId?.replaceAll("-", "")) throw new DuplicateCheckout();
      const state = await inspectTrial(config, previous, api);
      if (state === "unknown") throw new Error("Subscription status unavailable.");
      if (state !== "ended") {
        return new Response("Wait for the previous test subscription to end before switching.", { status: 409, headers });
      }
    }
    const location = await startCheckout(config, session.id, api, async row => {
      const { data, error } = await writer().rpc("bind_research_test_checkout", {
        p_owner_id: row.owner_id, p_provider: row.provider, p_external_key: row.external_key,
        p_amount_minor: row.amount_minor, p_previous_id: previous?.id ?? null,
      });
      if (error) throw error;
      if (data !== true) throw new DuplicateCheckout();
    }, previous);
    if (location) return new Response(null, { status: 303, headers: { ...headers, Location: location } });
  } catch (error) {
    if (error instanceof DuplicateCheckout) {
      return new Response("Check Billing before trying again. A checkout may still be awaiting confirmation.", { status: 409, headers });
    }
  }
  return new Response("Test checkout could not start. Return to Billing and try again.", { status: 503, headers });
}
