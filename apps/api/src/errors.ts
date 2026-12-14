import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { CONFLICT_MESSAGES, type ConflictCode } from '@aghora/shared';

/** An expected failure with a stable machine-readable code, sent as `{ code, message }`. */
export class DomainError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

/**
 * A "someone else changed this" error, with the shared plain-English message for `key`
 * (packages/shared/src/messages.ts). `code` is what the client receives; it defaults to
 * `key` and differs only where one code has more than one cause.
 */
export function conflict(key: ConflictCode, code: string = key, status = 409): DomainError {
  return new DomainError(code, status, CONFLICT_MESSAGES[key]);
}

/** Error responses are always `{ code, message, fields? }`. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof DomainError) {
      return reply.status(err.status).send({ code: err.code, message: err.message });
    }
    if (err instanceof ZodError) {
      const { formErrors, fieldErrors } = err.flatten();
      return reply.status(400).send({
        code: 'VALIDATION',
        message: formErrors[0] ?? 'Invalid request',
        fields: fieldErrors,
      });
    }
    const status = 'statusCode' in err ? err.statusCode : undefined;
    if (status && status >= 400 && status < 500) {
      // Fastify's own client errors (malformed JSON, unsupported media type, ...).
      return reply.status(status).send({ code: 'BAD_REQUEST', message: err.message });
    }
    req.log.error(err);
    return reply.status(500).send({ code: 'INTERNAL', message: 'Internal server error' });
  });
}

/** True if `err` (or the driver error drizzle wrapped in `cause`) violates unique `constraint`. */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const pg = e as { code?: unknown; constraint?: unknown };
    if (pg.code === '23505') return pg.constraint === constraint;
  }
  return false;
}
