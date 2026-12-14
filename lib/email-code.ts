export const emailCodePattern = "[0-9]{6}";
const sixDigits = new RegExp("^" + emailCodePattern + "$");

export function emailCodeError(value: string) {
  if (sixDigits.test(value)) return "";
  if (/^[0-9]{7,}$/.test(value)) {
    return "PenPal needs six digits. Do not shorten a longer code. Check your latest PenPal email.";
  }
  return "Enter the six-digit code from your email.";
}

export function emailCodeHint(value: string) {
  return /^[0-9]{0,6}$/.test(value) ? "" : emailCodeError(value);
}
