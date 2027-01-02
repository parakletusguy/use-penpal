import { z } from "zod";
import { getSession } from "@/lib/supabase";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { matchesReceiver, paystackApi, testSettings } from "@/lib/paystack";
import { latestPaidTrial } from "@/lib/paystack-trials";
import { stopRenewal } from "@/lib/paystack-subscription";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };
const reply = (message: string, status: number) => new Response(message, { status, headers });
export const maxDuration = 60;

// A stop request can be made after new checkouts are paused. Only the verified webhook
// applies a cancellation to the ledger, so no request here can shorten prepaid access.
export async function POST(request: Request) {
  const config = testSettings(process.env);
  if (!config) return reply("Test subscription unavailable.", 404);
  if (!matchesReceiver(request, config.origin) || request.headers.get("origin") !== config.origin ||
      request.headers.get("sec-fetch-site") === "cross-site") return reply("Open Billing in PenPal.", 403);
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") {
    return reply("Use the form in Billing.", 415);
  }
  try {
    const session = await getSession();
    if (!session) return reply("Sign in to PenPal.", 401);
    if (session.id !== config.owner) return reply("Test subscription unavailable.", 404);
    const bytes = await readBoundedUpload(request, 512);
    if (!bytes) return reply("Use the form in Billing.", 413);
    const form = new URLSearchParams(bytes.toString("utf8"));
    const id = z.uuid().safeParse(form.get("trial"));
    if (form.size !== 2 || form.get("confirm") !== "stop" || !id.success) {
      return reply("Confirm that you want to stop test renewal.", 400);
    }
    const trial = await latestPaidTrial(config, session.id);
    if (!trial || id.data !== trial.id) return reply("This subscription changed. Refresh Billing first.", 409);
    const result = await stopRenewal(config, trial, paystackApi(config));
    if (result === "unknown") return reply("The subscription could not be confirmed. Check Billing.", 503);
    return new Response(null, { status: 303, headers: { ...headers,
      Location: config.origin + "/app/settings/billing?renewal=check" } });
  } catch {
    return reply("Check Billing before trying again. Test renewal could not be confirmed.", 503);
  }
}
