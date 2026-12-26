import { z } from "zod";

type Get = (path: string) => Promise<unknown>;
type Refund = { reference: string; transactionId: number; amountMinor: number; currency: string; occurredAt: string };

// Both numeric API values and canonical decimal strings occur in Paystack payloads.
// Refuse IDs beyond JS integer precision and amounts beyond the ledger's integer column.
const id = z.union([z.number(), z.string().regex(/^[1-9]\d{0,15}$/).transform(Number)]).pipe(z.int().positive());
const amount = id.pipe(z.int().max(2_147_483_647));
const currency = z.string().regex(/^[A-Z]{3}$/);
const reference = z.string().regex(/^[a-zA-Z0-9_=.-]{1,160}$/).refine(value => value !== "." && value !== "..");
const refundReference = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/).nullish();
const stamp = z.iso.datetime({ offset: true }).nullish();
const notice = z.object({
  domain: z.literal("test"), status: z.literal("processed"), integration: id,
  transaction_reference: reference, transaction: id.optional(), transaction_id: id.optional(),
  id: id.optional(), refund_reference: refundReference, amount, currency,
});
const transaction = z.object({
  id, domain: z.string(), reference, integration: id.optional(), currency, amount, status: z.string(),
});
const row = z.object({
  id, integration: id, transaction: id, domain: z.string(), currency, amount,
  reference: refundReference, status: z.enum(["pending", "processing", "needs-attention", "failed", "processed"]),
  refunded_at: stamp, updated_at: stamp, updatedAt: stamp,
});
const pageSize = 50;
const meta = z.object({
  page: z.int().positive(), pageCount: z.int().positive(), perPage: z.int().positive().max(pageSize),
  total: z.int().positive(), skipped: z.int().nonnegative().optional(),
});
const list = z.object({ status: z.literal(true), data: z.array(row).max(pageSize), meta: meta.optional() });

function retry(): never {
  throw new Error("Refund confirmation is incomplete. Retry later.");
}

async function read<T>(get: Get, path: string, schema: z.ZodType<T>): Promise<T> {
  try {
    return schema.parse(await get(path));
  } catch {
    // Transport and parse errors can contain credentials, customer details or payment references.
    return retry();
  }
}

type Item = z.infer<typeof row>;
function processedAt(refund: Item) {
  return refund.refunded_at ?? refund.updated_at ?? refund.updatedAt;
}

// Input is the data from an authenticated refund.processed event. A partial refund
// is a notification to reconcile the entire payment, never a delta to add to the ledger.
export async function confirmedRefund(data: unknown, merchant: string, get: Get): Promise<Refund | null> {
  const event = notice.safeParse(data);
  if (!event.success || String(event.data.integration) !== merchant) return null;
  const n = event.data;
  const { data: payment } = await read(get, "/transaction/verify/" + encodeURIComponent(n.transaction_reference),
    z.object({ status: z.literal(true), data: transaction }));
  if (payment.domain !== "test" || payment.reference !== n.transaction_reference || payment.currency !== n.currency ||
      payment.amount < n.amount || (payment.integration !== undefined && payment.integration !== n.integration) ||
      [n.transaction, n.transaction_id].some(value => value !== undefined && value !== payment.id)) return null;
  if (payment.status !== "success" && payment.status !== "reversed") retry();

  const ids = new Set<number>();
  const references = new Set<string>();
  let amountMinor = 0;
  let latest = -Infinity;
  let matched = false;
  let pages = 1;
  let total: number | undefined;
  let detailReads = 0;
  for (let page = 1; page <= pages; page++) {
    const path = "/refund?transaction=" + payment.id + "&currency=" + payment.currency +
      "&perPage=" + pageSize + "&page=" + page;
    const { data: rows, meta } = await read(get, path, list);
    // A changing offset or duplicate ID could hide another refund. Retry the
    // complete read to avoid an incomplete or double-counted total.
    if (meta) {
      if (meta.page !== page || meta.pageCount > 10 || Math.ceil(meta.total / meta.perPage) !== meta.pageCount ||
          (meta.skipped !== undefined && meta.skipped !== ids.size) || (page - 1) * meta.perPage !== ids.size ||
          rows.length !== Math.min(meta.perPage, meta.total - ids.size) ||
          (page > 1 && (meta.total !== total || meta.pageCount !== pages))) retry();
      pages = meta.pageCount;
      total = meta.total;
    } else if (page !== 1 || rows.length === pageSize) retry();

    for (const item of rows) {
      if (item.domain !== "test" || item.integration !== n.integration ||
          item.transaction !== payment.id || item.currency !== n.currency) return null;
      if (ids.has(item.id)) retry();
      ids.add(item.id);
      let key = item.reference?.toLowerCase();
      if (item.status !== "processed") continue;

      let date = processedAt(item);
      if (!date || (!key && n.refund_reference && item.amount === n.amount)) {
        // Some list responses only include createdAt, which is the request time.
        if (++detailReads > 10) retry();
        const { data: detail } = await read(get, "/refund/" + item.id, z.object({ status: z.literal(true), data: row }));
        if (detail.id !== item.id || detail.integration !== item.integration || detail.transaction !== item.transaction ||
            detail.domain !== item.domain || detail.currency !== item.currency || detail.amount !== item.amount ||
            (key && detail.reference && detail.reference.toLowerCase() !== key)) return null;
        if (detail.status !== "processed") retry();
        key ??= detail.reference?.toLowerCase();
        date ??= processedAt(detail);
      }
      if (key && references.has(key)) return null;
      if (key) references.add(key);
      if (!date || !Number.isFinite(Date.parse(date))) retry();
      latest = Math.max(latest, Date.parse(date));
      amountMinor += item.amount;
      if (amountMinor > payment.amount) return null;
      if (item.amount === n.amount && (n.id === undefined || n.id === item.id) &&
          (!n.refund_reference || n.refund_reference.toLowerCase() === key)) matched = true;
    }
  }
  if (!matched) retry();
  return { reference: payment.reference, transactionId: payment.id, amountMinor, currency: payment.currency,
    occurredAt: new Date(latest).toISOString() };
}
