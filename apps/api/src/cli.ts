/**
 * Admin commands for a shell on the server. In the Docker image:
 *   docker compose exec api npm run -s create-owner -- <phone> "<name>"
 *   docker compose exec api npm run -s reset-password -- <phone>
 *   docker compose exec api npm run -s reset-totp -- <phone>
 *   docker compose exec api npm run -s revoke-all-sessions
 *   docker compose exec api npm run -s link-sso-owner -- --sso <username> --name "<full name>"
 *   docker compose exec api npm run -s seed-items
 * The password comes from AGHORA_PASSWORD if set, else a hidden prompt (asked twice), else
 * the first line of stdin when stdin is not a terminal.
 */
import { ZodError } from 'zod';
import { createOwner, linkSsoOwner, resetPassword, resetTotp, revokeAllSessions } from './admin/commands.js';
import { closeDb, createDb, type Db } from './db/client.js';
import { DomainError } from './errors.js';
import { seedStarterItems, STARTER_ITEMS } from './procurement/items.js';

const USAGE = `Usage:
  create-owner <phone> <name>   add an owner (asks for the password)
  reset-password <phone>        set a new password (asks for it); signs the user out, and any already-open screen stops working within 15 minutes
  reset-totp <phone>            turn off the authenticator code (lost phone); signs the user out, and any already-open screen stops working within 15 minutes
  revoke-all-sessions           sign every user out (after changing JWT_SECRET, or a suspected break-in)
  link-sso-owner --sso <username> --name <name>
                                add an owner who signs in only through the urjaai SSO (no phone, no
                                password); does nothing if that SSO user is already linked
  seed-items                    add the starter item master (cement, steel, sand, bricks, tools...);
                                items whose code already exists are left alone. Check the GST rates.

The password is read from AGHORA_PASSWORD if set, otherwise asked for.`;

/** Reads one line from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const done = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      process.stdout.write('\n');
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003') return done(new Error('Cancelled'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readFirstLine(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) {
    data += String(chunk);
    if (data.includes('\n')) break;
  }
  return data.split(/\r?\n/)[0] ?? '';
}

async function readPassword(): Promise<string> {
  const fromEnv = process.env.AGHORA_PASSWORD;
  if (fromEnv) return fromEnv;
  if (!process.stdin.isTTY) return readFirstLine();
  const first = await promptHidden('New password (at least 8 characters): ');
  const second = await promptHidden('Type it again: ');
  if (first !== second) throw new Error('The two passwords do not match');
  return first;
}

/** Parses `--flag value` pairs; anything else is a usage error. */
function flags(args: string[], allowed: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!.replace(/^--/, '');
    const value = args[i + 1];
    if (!args[i]!.startsWith('--') || !allowed.includes(key) || value === undefined) throw new UsageError();
    out[key] = value;
  }
  return out;
}

async function run(db: Db, command: string | undefined, args: string[]): Promise<string> {
  switch (command) {
    case 'create-owner': {
      const [phone, ...nameParts] = args;
      const name = nameParts.join(' ');
      if (!phone || !name) throw new UsageError();
      const { id } = await createOwner(db, { phone, name, password: await readPassword() });
      return `Owner ${name} (${phone}) created, id ${id}. They can sign in now; turn on the authenticator in the app.`;
    }
    case 'reset-password': {
      const [phone] = args;
      if (!phone) throw new UsageError();
      const { revoked } = await resetPassword(db, { phone, password: await readPassword() });
      return `Password changed for ${phone}; ${revoked} session(s) signed out.`;
    }
    case 'reset-totp': {
      const [phone] = args;
      if (!phone) throw new UsageError();
      const { revoked } = await resetTotp(db, { phone });
      return `Authenticator turned off for ${phone}; ${revoked} session(s) signed out. They should set it up again after signing in.`;
    }
    case 'revoke-all-sessions': {
      if (args.length > 0) throw new UsageError();
      const { revoked } = await revokeAllSessions(db);
      return `${revoked} session(s) signed out. Everyone must sign in again; app tabs already open stop working within 15 minutes, at once if JWT_SECRET was changed.`;
    }
    case 'link-sso-owner': {
      const { sso, name } = flags(args, ['sso', 'name']);
      if (!sso || !name) throw new UsageError();
      const u = await linkSsoOwner(db, { ssoUsername: sso, name });
      if (u.created) return `Owner ${u.name} created, id ${u.id}, linked to SSO user ${sso}. They sign in with "Owner: sign in with urjaai SSO" on the sign-in page.`;
      return `SSO user ${sso} is already linked to owner ${u.name}, id ${u.id}${u.active ? '' : ' (INACTIVE: activate them in Users)'}. Nothing changed.`;
    }
    case 'seed-items': {
      if (args.length > 0) throw new UsageError();
      const added = await seedStarterItems(db);
      return `${added} starter item(s) added (${STARTER_ITEMS.length - added} already there). Check their GST rates with the CA in Purchase > Items.`;
    }
    default:
      throw new UsageError();
  }
}

class UsageError extends Error {}

function messageOf(err: unknown): string {
  if (err instanceof ZodError) return err.issues.map((i) => i.message).join('; ');
  if (err instanceof DomainError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

const [command, ...args] = process.argv.slice(2);
if (!command || command === '--help' || command === '-h') {
  console.log(USAGE);
  process.exit(command ? 0 : 1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const db = createDb(url, { max: 1 });
let exitCode = 0;
try {
  console.log(await run(db, command, args));
} catch (err) {
  console.error(err instanceof UsageError ? USAGE : `Error: ${messageOf(err)}`);
  exitCode = 1;
} finally {
  await closeDb(db);
}
process.exit(exitCode);
