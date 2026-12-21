import { getSession, writer } from "@/lib/supabase";
import { readPilotEnrollment } from "@/lib/pilot";
import { readAccountBilling } from "@/lib/billing";
import { matchesReceiver, paystackApi, startCheckout, testSettings } from "@/lib/paystack";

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
    const location = await startCheckout(config, session.id, paystackApi(config), async row => {
      const { error } = await writer().from("research_billing_subscriptions").insert(row);
      if (error?.code === "23505") throw new DuplicateCheckout();
      if (error) throw error;
    });
    if (location) return new Response(null, { status: 303, headers: { ...headers, Location: location } });
  } catch (error) {
    if (error instanceof DuplicateCheckout) {
      return new Response("This test checkout has already started. Check Billing before trying again.", { status: 409, headers });
    }
  }
  return new Response("Test checkout could not start. Return to Billing and try again.", { status: 503, headers });
}
