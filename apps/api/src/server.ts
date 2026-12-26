import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { closeDb, createDb } from './db/client.js';
import { prepareDatabase } from './startup.js';
import { startEscalationTimer } from './alerts/escalations.js';

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const startupLog = {
  info: (msg: string) => console.log(msg),
  warn: (msg: string) => console.warn(msg),
};

// Migrations and seed run before the port opens, so the healthcheck passes only once they are done.
await prepareDatabase(db, startupLog);
const app = await buildApp({ db, config });

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received: closing the server`);
  try {
    await app.close(); // stops accepting connections and waits for in-flight requests
    await closeDb(db);
    process.exit(0);
  } catch (err) {
    console.error('Error during shutdown', err);
    process.exit(1);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// Escalation matrix and expiry reminders, evaluated in-process on a timer.
startEscalationTimer(app);
await app.listen({ port: config.PORT, host: '0.0.0.0' });
console.log(`API listening on port ${config.PORT}`);
