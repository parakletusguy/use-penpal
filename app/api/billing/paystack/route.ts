import { receiveBillingDelivery } from "@/lib/billing";
import { matchesReceiver, paystackApi, testSettings } from "@/lib/paystack";
import { boundTrial, fullyRefunded } from "@/lib/paystack-trials";
import { paystackAdapter } from "@/lib/paystack-events";

const reply = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
export const maxDuration = 60;

export async function POST(request: Request) {
  const config = testSettings(process.env);
  if (!config || !matchesReceiver(request, config.origin)) return reply(404);
  try {
    // Keep servicing existing test subscriptions after new checkout is switched off.
    const adapter = paystackAdapter(config, paystackApi(config), {
      find: reference => boundTrial(config, reference),
      fullyRefunded: (binding, id, amount) => fullyRefunded(config, binding, id, amount),
    });
    const result = await receiveBillingDelivery(request, adapter);
    switch (result) {
      case "recorded": case "duplicate": case "ignored": return reply(200);
      case "unverified": return reply(401);
      case "invalid": return reply(400);
      case "conflict": return reply(409);
      case "unbound": return reply(503);
    }
  } catch { return reply(503); }
}
