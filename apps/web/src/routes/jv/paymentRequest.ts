/** Only a random reference is retained. Payment amounts and bank details stay in memory. */
export const paymentRequestKey = (userId: string, trancheId: string) => `aghora.jv-payment.${userId}.${trancheId}`;
export function readPaymentRequest(userId: string, trancheId: string): string | null {
  try {
    const value = sessionStorage.getItem(paymentRequestKey(userId, trancheId));
    return value && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : null;
  } catch { return null; }
}
