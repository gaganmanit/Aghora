import type { DocType } from '@aghora/shared';
import { api, ApiError, isNetworkFailure } from '../api';

/**
 * Pass 13, 1.1 (research R1): the outbox. A daily report, a site cash entry, a job measurement or a
 * delivery without an order that could not reach the server (no signal) is kept on the phone, in
 * IndexedDB, with its photos and its request id, under the signed-in person's id. It is sent, oldest
 * first, while the app is open: when the app starts, when the phone comes online, and on Send now.
 *
 * Each send repeats the whole save with the ids made when it was first tried: the create (the server
 * answers a resend with the first record), then each photo not yet sent (each with its own upload id,
 * which the server also answers once), then the submit if the record is still a draft. So a send cut
 * off half way, or sent twice, still makes one record with each photo once.
 *
 * Attendance never comes here: its own draft is never sent by itself (AttendancePage).
 */
export const OUTBOX_KINDS = ['dpr', 'site_cash', 'job_measurement', 'grn_without_order'] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

export interface OutboxFile {
  blob: Blob;
  name: string;
  type: string;
  /** The upload's own request id, kept so a resend never files the photo twice. */
  requestId: string;
}

export interface OutboxEntry {
  id: string;
  /** Only this person can send it, see it or delete it. */
  userId: string;
  kind: OutboxKind;
  /** "Daily report, VILLA-1, 26 Dec 2026". */
  label: string;
  /** What was typed, one plain line each, shown by Open when the create itself was refused. */
  summary: string[];
  createPath: string;
  /** The create's body, with its request id. */
  body: Record<string, unknown> & { requestId: string };
  docType: DocType;
  files: OutboxFile[];
  /** `/api/dpr/:id/submit` when the person pressed Submit; null for a draft. */
  submitPath: string | null;
  /** Where the saved record opens, with `:id` for its id. */
  openPath: string;
  createdAt: number;
  /** The record the server made, once it answered. */
  recordId: string | null;
  /** Photos sent so far. */
  uploaded: number;
  /** The server's refusal (a 4xx); the entry waits for Open or Discard. */
  error: { code: string; message: string } | null;
}

export type OutboxDraft = Omit<OutboxEntry, 'id' | 'createdAt' | 'recordId' | 'uploaded' | 'error'>;

/** Where entries are kept: IndexedDB in the browser, a map in tests. */
export interface OutboxStore {
  all(): Promise<OutboxEntry[]>;
  put(entry: OutboxEntry): Promise<void>;
  remove(id: string): Promise<void>;
}

const DB_NAME = 'aghora-outbox';
const STORE = 'entries';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** The browser's IndexedDB: one database, one store keyed by the entry's id. */
export function indexedDbStore(): OutboxStore {
  let opened: Promise<IDBDatabase> | null = null;
  const db = () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'id' });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => {
        opened = null;
        reject(r.error);
      };
    });
    return opened;
  };
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const t = (await db()).transaction(STORE, mode);
    const result = await request(fn(t.objectStore(STORE)));
    await new Promise<void>((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
    return result;
  };
  return {
    all: () => run('readonly', (s) => s.getAll() as IDBRequest<OutboxEntry[]>),
    put: async (entry) => {
      await run('readwrite', (s) => s.put(entry));
    },
    remove: async (id) => {
      await run('readwrite', (s) => s.delete(id));
    },
  };
}

/** A store in memory, for tests and for a browser without IndexedDB. */
export function memoryStore(): OutboxStore {
  const map = new Map<string, OutboxEntry>();
  return {
    all: async () => [...map.values()].map((e) => ({ ...e })),
    put: async (e) => void map.set(e.id, { ...e }),
    remove: async (id) => void map.delete(id),
  };
}

let store: OutboxStore | null = null;
const current = () => (store ??= typeof indexedDB === 'undefined' ? memoryStore() : indexedDbStore());
/** Tests put a fake IndexedDB here. */
export function setOutboxStore(s: OutboxStore | null): void {
  store = s;
  notify();
}

const listeners = new Set<() => void>();
function notify() {
  for (const l of listeners) l();
}
/** Calls back whenever an entry is added, sent, refused or deleted. */
export function subscribeOutbox(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** This person's entries, oldest first. */
export async function entriesOf(userId: string): Promise<OutboxEntry[]> {
  return (await current().all()).filter((e) => e.userId === userId).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export async function countOutbox(userId: string): Promise<number> {
  return (await entriesOf(userId)).length;
}

/** Keeps an entry on the phone. Only the four kinds above; attendance and anything else is refused. */
export async function queueEntry(draft: OutboxDraft): Promise<OutboxEntry> {
  if (!(OUTBOX_KINDS as readonly string[]).includes(draft.kind)) throw new Error(`${draft.kind} cannot wait in the outbox`);
  const entry: OutboxEntry = { ...draft, id: crypto.randomUUID(), createdAt: Date.now(), recordId: null, uploaded: 0, error: null };
  await current().put(entry);
  notify();
  return entry;
}

export async function discardEntry(userId: string, id: string): Promise<void> {
  const e = (await entriesOf(userId)).find((x) => x.id === id);
  if (!e) return;
  await current().remove(id);
  notify();
}

/** Sign-out after the person agreed: this person's entries go. Nobody else's are touched. */
export async function clearOutbox(userId: string): Promise<void> {
  for (const e of await entriesOf(userId)) await current().remove(e.id);
  notify();
}

/** An entry waiting more than 7 days is shown in red. It is never deleted by itself. */
export const OLD_AFTER_MS = 7 * 86_400_000;
export const isOld = (e: OutboxEntry, now = Date.now()) => now - e.createdAt > OLD_AFTER_MS;

function fileForm(docType: DocType, docId: string, f: OutboxFile): FormData {
  const form = new FormData();
  form.append('docType', docType);
  form.append('docId', docId);
  form.append('requestId', f.requestId);
  form.append('file', new File([f.blob], f.name, { type: f.type }));
  return form;
}

/** One entry, from the top: create (or its first answer again), the photos not yet sent, then the submit. */
async function sendOne(entry: OutboxEntry): Promise<void> {
  const created = await api<{ id: string; status?: string }>(entry.createPath, { method: 'POST', body: entry.body });
  let e: OutboxEntry = { ...entry, recordId: created.id };
  await current().put(e);
  for (const f of e.files.slice(e.uploaded)) {
    await api(`/api/files`, { method: 'POST', body: fileForm(e.docType, created.id, f) });
    e = { ...e, uploaded: e.uploaded + 1 };
    await current().put(e);
  }
  if (e.submitPath && (created.status === undefined || created.status === 'draft')) {
    await api(e.submitPath.replace(':id', created.id), { method: 'POST', body: {} });
  }
}

let running: Promise<SendResult> | null = null;
export interface SendResult {
  sent: number;
  refused: number;
  /** True when the phone still had no signal, so the rest wait. */
  offline: boolean;
}

/**
 * Sends this person's entries, oldest first. A refusal (4xx) stops that entry with the server's
 * message and the next is tried; an entry already refused is tried again only on Send now (`retry`).
 * No signal, or the server not answering, stops the run: the rest wait for the next try.
 */
export function sendOutbox(userId: string, opts: { retry?: boolean } = {}): Promise<SendResult> {
  if (running) return running;
  running = (async () => {
    const result: SendResult = { sent: 0, refused: 0, offline: false };
    for (const entry of await entriesOf(userId)) {
      if (entry.error && !opts.retry) continue;
      try {
        await sendOne(entry);
        await current().remove(entry.id);
        result.sent += 1;
        notify();
      } catch (err) {
        if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 408 && err.status !== 429) {
          const latest = (await current().all()).find((x) => x.id === entry.id) ?? entry;
          await current().put({ ...latest, error: { code: err.code, message: err.message } });
          result.refused += 1;
          notify();
          continue;
        }
        if (!isNetworkFailure(err) && !(err instanceof ApiError)) throw err;
        result.offline = true;
        notify();
        break;
      }
    }
    return result;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** "2 entries waiting to send". */
export const waitingText = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'} waiting to send`;
/** Asked at sign-out while entries wait. */
export const signOutText = (n: number) => `${n} ${n === 1 ? 'entry has' : 'entries have'} not been sent. Sign out and delete ${n === 1 ? 'it' : 'them'}?`;
