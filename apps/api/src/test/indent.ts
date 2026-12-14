import type { BillWorld } from './fixtures.js';

/** Simulate editing or submitting the exact copy opened by the supervisor. */
export function writeIndent(w: BillWorld, doc: { id: string; updatedAt: string }, patch?: Record<string, unknown>) {
  return w.app.inject({
    method: patch ? 'PATCH' : 'POST',
    url: '/api/indents/' + doc.id + (patch ? '' : '/submit'),
    headers: { authorization: 'Bearer ' + w.supervisor.token, 'if-match': JSON.stringify(doc.updatedAt) },
    payload: patch ?? {},
  });
}
