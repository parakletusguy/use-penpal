// A PostgREST cap can be smaller than either requested range. Advance by the
// rows actually returned and never present a truncated page as a complete audit.
export async function readRecordPages<Row>(ids: string[] | undefined, idOf: (row: Row) => string,
  page: (batch: string[] | undefined, from: number, to: number) =>
    PromiseLike<{ data: Row[] | null; count: number | null; error: unknown }>,
  maximum = Infinity) {
  const rows: Row[] = [];
  const seen = new Set<string>();
  const unique = ids && [...new Set(ids)];
  // Keep the IN filter short enough for a request URL.
  const batchSize = 80;
  for (let start = 0; start < (unique?.length ?? 1); start += batchSize) {
    const batch = unique?.slice(start, start + batchSize);
    // Claim reviews intentionally read one extra row to detect a bounded review.
    const remaining = maximum - rows.length;
    if (remaining <= 0) break;
    let offset = 0;
    let total: number | undefined;
    do {
      const end = Math.min(offset + (batch?.length ?? 250), remaining);
      const { data, count, error } = await page(batch, offset, end - 1);
      if (error) throw error;
      if (!data || offset + data.length > end || count === null || !Number.isSafeInteger(count) || count < offset + data.length ||
          (total !== undefined && total !== count) || (!data.length && offset < count)) {
        throw new Error("Incomplete record list. Reload the project to try again.");
      }
      total = count;
      for (const row of data) {
        const id = idOf(row);
        if (seen.has(id) || (batch && !batch.includes(id))) throw new Error("Record list changed during reading.");
        seen.add(id);
        rows.push(row);
      }
      offset += data.length;
    } while (offset < Math.min(total, remaining));
  }
  return rows;
}
