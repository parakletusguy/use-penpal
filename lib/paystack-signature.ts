import { createHmac, timingSafeEqual } from "node:crypto";

// Paystack signs the timestamp and the original request bytes. Parse JSON only after this check.
// Event deduplication is separate because a retry gets a fresh timestamp and signature.
export function verifyPaystackSignature(raw: Uint8Array, headers: Headers, secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const header = headers.get("paystack-signature");
  if (!header || !/^whsec_\S+$/.test(secret) || !Number.isSafeInteger(nowSeconds)) return false;

  let timestamp: number | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const field = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (field === "t") {
      if (timestamp !== undefined || !/^\d+$/.test(value)) return false;
      timestamp = Number(value);
    } else if (field === "v1") {
      const entry = /^whk_[^:\s,]+:([0-9a-f]{128})$/.exec(value);
      if (entry) signatures.push(entry[1]);
    }
  }
  if (!timestamp || !Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300 || !signatures.length) {
    return false;
  }

  const expected = createHmac("sha512", secret).update(timestamp + ".").update(raw).digest();
  let matched = false;
  for (const signature of signatures) {
    if (timingSafeEqual(expected, Buffer.from(signature, "hex"))) matched = true;
  }
  return matched;
}
