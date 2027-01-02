export type EmailCodeLength = 6 | 8;

export function emailCodeLength(value: string | undefined): EmailCodeLength | null {
  if (value === undefined || value === "6") return 6;
  return value === "8" ? 8 : null;
}

export const codesUnavailable = "Email codes are temporarily unavailable. Please try again later.";
export const digitCount = (length: EmailCodeLength) => length === 8 ? "eight" : "six";
export const emailCodePattern = (length: EmailCodeLength) => `[0-9]{${length}}`;

export function emailCodeError(value: string, length: EmailCodeLength) {
  if (/^[0-9]+$/.test(value)) {
    if (value.length === length) return "";
    if (value.length > length) {
      return `PenPal needs ${digitCount(length)} digits. Do not shorten a longer code. Check your latest PenPal email.`;
    }
  }
  return `Enter the ${digitCount(length)}-digit code from your email.`;
}

export function emailCodeHint(value: string, length: EmailCodeLength) {
  return value.length <= length && /^[0-9]*$/.test(value) ? "" : emailCodeError(value, length);
}
