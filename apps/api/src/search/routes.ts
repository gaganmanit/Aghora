import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { search } from './search.js';

/** Pass 11, 4.11: `GET /api/search?q=` for anyone signed in; each kind only where the role may open it. */
const query = z.object({ q: z.string().max(200).optional().default('') }).strict();

export async function searchRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/search', { preHandler: [app.authenticate] }, async (req, reply) => {
    const { q } = query.parse(req.query);
    reply.header('cache-control', 'no-store');
    return { results: await search(app.db, req.user, q) };
  });
}
