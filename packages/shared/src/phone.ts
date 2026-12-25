/**
 * Pass 11, 4.1. An Indian mobile is stored and looked up as its ten digits, so a phone
 * saved as "+91 98000 00000" signs in when "9800000000" is typed, and the other way round.
 * Spaces, dashes and brackets are removed. A leading +91, a 91 on a twelve-digit number or a
 * 0 on an eleven-digit number is dropped when ten digits starting 6 to 9 remain. Any other
 * number (a foreign one with its +) is kept with its + and digits.
 */
export function normaliseIndianMobile(phone: string): string {
  const compact = phone.replace(/[\s\-()]/g, "");
  const m = /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(compact);
  return m ? m[1]! : compact;
}
