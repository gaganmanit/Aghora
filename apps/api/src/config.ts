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
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
