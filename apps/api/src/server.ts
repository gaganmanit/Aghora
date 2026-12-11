import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const app = await buildApp({ db, config });
await app.listen({ port: config.PORT, host: '0.0.0.0' });
