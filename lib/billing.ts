import "server-only";
import { z } from "zod";
import { writer } from "@/lib/supabase";
import { readBoundedUpload } from "@/lib/bounded-upload";
import { ingestBillingDelivery, type BillingAdapter } from "./billing-delivery.ts";

// Keep the original bytes intact for the adapter's signature check.
export async function receiveBillingDelivery(request: Request, adapter: BillingAdapter) {
  const raw = await readBoundedUpload(request, 256 * 1024);
  if (!raw) return "invalid";
  return ingestBillingDelivery(raw, request.headers, adapter, async (args) => {
    const { data, error } = await writer().rpc("record_research_billing_event", args);
    if (error) throw error;
    return data;
  });
}

const stamp = z.iso.datetime({ offset: true });
const payment = z.object({
  id: z.uuid(),
  isTest: z.boolean().optional(),
  paidAt: stamp,
  currency: z.string().regex(/^[A-Z]{3}$/),
  amountMinor: z.number().int().positive(),
  refundedMinor: z.number().int().nonnegative(),
  periodStart: stamp,
  periodEnd: stamp,
}).refine((item) => item.refundedMinor <= item.amountMinor);
const billing = z.object({
  accessUntil: stamp.nullable(),
  renewalFailed: z.boolean(),
  cancellationAt: stamp.nullable(),
  payments: z.array(payment),
});

export async function hasBillingSubscription(ownerId: string) {
  const { data, error } = await writer().from("research_billing_subscriptions")
    .select("id").eq("owner_id", ownerId).limit(1).maybeSingle();
  if (error) throw error;
  return data !== null;
}

export async function readAccountBilling(ownerId: string) {
  const { data, error } = await writer().rpc("read_research_billing", { p_owner_id: ownerId });
  if (error) throw error;
  return billing.nullable().parse(data);
}

export async function readPaymentReceipt(ownerId: string, receiptId: string) {
  const { data, error } = await writer().rpc("read_research_billing_receipt", {
    p_owner_id: ownerId, p_receipt_id: receiptId,
  });
  if (error) throw error;
  return payment.nullable().parse(data);
}

export function formatBillingAmount(minor: number, currency: string) {
  const formatter = new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "code" });
  return formatter.format(minor / 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2));
}

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
export const formatBillingDate = (value: string) => date.format(new Date(value)) + " UTC";
