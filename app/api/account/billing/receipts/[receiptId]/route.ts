import { formatBillingAmount, formatBillingDate, readPaymentReceipt } from "@/lib/billing";
import { getSession } from "@/lib/supabase";
import { projectIdSchema } from "@/lib/workflow";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const reply = (error: string, status: number) => Response.json({ error }, { status, headers });
type Context = { params: Promise<{ receiptId: string }> };

export async function GET(_request: Request, { params }: Context) {
  const { receiptId } = await params;
  if (!projectIdSchema.safeParse(receiptId).success) return reply("Payment record not found.", 404);
  try {
    const session = await getSession();
    if (!session) return reply("Sign in again to download this payment record.", 401);
    const item = await readPaymentReceipt(session.id, receiptId);
    if (!item) return reply("Payment record not found.", 404);
    const text = [
      "PenPal payment record",
      `Record ${item.id}`,
      `Paid ${formatBillingDate(item.paidAt)}`,
      `Amount ${formatBillingAmount(item.amountMinor,item.currency)}`,
      `Refunded ${formatBillingAmount(item.refundedMinor,item.currency)}`,
      `Billing period ${formatBillingDate(item.periodStart)} to ${formatBillingDate(item.periodEnd)}`,
      "",
    ].join("\n");
    return new Response(text, { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="penpal-payment-${item.id}.txt"` } });
  } catch {
    return reply("The payment record is temporarily unavailable.", 503);
  }
}
