import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';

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
