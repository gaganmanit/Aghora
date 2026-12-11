import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Config } from './config.js';
import type { Db } from './db/client.js';

export async function buildApp(opts: { db: Db; config: Config }): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.decorate('db', opts.db);
  app.decorate('config', opts.config);

  app.get('/api/health', async () => {
    await opts.db.execute(sql`select 1`);
    return { ok: true, db: true };
  });

  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
  }
}
