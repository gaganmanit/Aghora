/**
 * Pass 11, 4.9 (research D4): what the audit page may show. Every key that names a secret
 * (password, secret, token, hash, totp) reads "hidden" at any depth; a yes/no such as
 * `passwordChanged` stays, since it holds no secret. A bank account number shows "••" and its
 * last four digits.
 */
const SECRET = /password|secret|token|hash|totp/i;
const ACCOUNT_NO = /^(accountNo|account_no)$/;

export function maskAudit(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskAudit);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET.test(key)) out[key] = typeof v === 'boolean' || v === null ? v : 'hidden';
    else if (ACCOUNT_NO.test(key) && v !== null && v !== undefined) out[key] = `••${String(v).replace(/\D/g, '').slice(-4)}`;
    else out[key] = maskAudit(v);
  }
  return out;
}
