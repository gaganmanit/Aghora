import * as OTPAuth from 'otpauth';

const ISSUER = 'Aghora Buildcon';

function totp(secretBase32: string, label = 'user'): OTPAuth.TOTP {
  // RFC 6238 defaults (SHA1, 6 digits, 30 s): what authenticator apps expect.
  return new OTPAuth.TOTP({ issuer: ISSUER, label, secret: OTPAuth.Secret.fromBase32(secretBase32) });
}

/** A fresh base32 secret and the otpauth:// URL to show as a QR code. */
export function newTotpSecret(label: string): { secret: string; otpauthUrl: string } {
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  return { secret, otpauthUrl: totp(secret, label).toString() };
}

/** True if `code` is valid now, allowing one 30-second step of clock drift either way. */
export function verifyTotp(secretBase32: string, code: string): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  return totp(secretBase32).validate({ token: code, window: 1 }) !== null;
}
