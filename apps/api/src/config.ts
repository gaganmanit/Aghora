import { z } from 'zod';

/** Fastify's `trustProxy`: true (trust every hop) or the proxy addresses/CIDRs to trust. */
export type TrustProxy = boolean | string[];

/** "true" | "false" | "" | comma-separated addresses or CIDRs. */
export function parseTrustProxy(raw: string): TrustProxy {
  const v = raw.trim();
  if (v === '' || v === 'false') return false;
  if (v === 'true') return true;
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** An unset or empty variable is undefined (docker compose passes `${VAR:-}` as ""). */
const blankIsUnset = (v: unknown) => (v === '' ? undefined : v);

/** A bare https origin ("https://erp.example.com"), or unset. */
const origin = z.preprocess(
  blankIsUnset,
  z
    .string()
    .regex(/^https:\/\/[a-z0-9.-]+(:\d+)?$/, 'Must be an https address with no path, e.g. https://erp.example.com')
    .optional(),
);

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  TEST_DATABASE_URL: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  FILES_DIR: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3000),
  /** Set behind a reverse proxy (Caddy) so req.ip is the client's address, not the proxy's. */
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : parseTrustProxy(v))),
  /** Request/error logging to stdout (pino). Unset: no logging (tests). */
  LOG_LEVEL: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  ),
  /**
   * Owner sign-in through the urjaai SSO (GET /api/auth/sso), off unless BOTH are set:
   * the SSO username allowed in (X-SSO-User, e.g. "gagan") and the secret the nginx vhost
   * sends as X-SSO-Secret on that one location.
   */
  SSO_OWNER_USERNAME: z.preprocess(blankIsUnset, z.string().trim().min(1).max(100).optional()),
  SSO_PROXY_SECRET: z.preprocess(
    blankIsUnset,
    z
      .string()
      .regex(
        /^[A-Za-z0-9_-]{32,}$/,
        'SSO_PROXY_SECRET must be at least 32 characters of letters, digits, _ or - (it is pasted into the nginx vhost)',
      )
      .optional(),
  ),
  /**
   * For an ERP address outside the SSO's own domain, whose browsers never send the SSO cookie:
   * APP_URL is that address and SSO_URL the ERP address inside the SSO's domain. Owner sign-in
   * then starts at SSO_URL and comes back to APP_URL. Off unless both are set.
   */
  APP_URL: origin,
  SSO_URL: origin,
  /** Shared key the website's server sends with each enquiry (POST /api/website-enquiries). Unset: off. */
  WEBSITE_ENQUIRY_KEY: z.preprocess(
    blankIsUnset,
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{32,}$/, 'WEBSITE_ENQUIRY_KEY must be at least 32 characters of letters, digits, _ or -')
      .optional(),
  ),
  /**
   * The mailbox the ERP sends from (sign-in codes). Email sign-in is off unless host, user and
   * password are all set. The sender address is SMTP_USER.
   */
  SMTP_HOST: z.preprocess(blankIsUnset, z.string().trim().min(1).optional()),
  SMTP_PORT: z.preprocess(blankIsUnset, z.coerce.number().int().positive().optional()),
  SMTP_USER: z.preprocess(blankIsUnset, z.string().trim().email().optional()),
  SMTP_PASSWORD: z.preprocess(blankIsUnset, z.string().min(1).optional()),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
