import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { voucherWorld, call, type Signed, type VoucherWorld } from '../test/fixtures.js';

/** A supervisor sees only their assigned sites everywhere; no assignment means no site. */
let w: VoucherWorld;
let unassigned: Signed;
const date = '2026-12-21';

beforeAll(async () => {
  w = await voucherWorld();
  unassigned = await w.newUser('9800000041', 'supervisor');
}, 60_000);
afterAll(async () => { await w?.ctx.close(); });

describe('Supervisor with no assigned project', () => {
  it('lists no project and no site report', async () => {
    expect((await call(w.app, unassigned, 'GET', '/api/projects')).json()).toEqual([]);
    const summary = (await call(w.app, unassigned, 'GET', '/api/dpr/summary')).json();
    expect(summary).toMatchObject({ activeProjects: 0, projects: [] });
  });

  it('cannot read or mark attendance on any project', async () => {
    const reads = [
      call(w.app, unassigned, 'GET', `/api/projects/${w.projectId}/attendance?from=${date}&to=${date}`),
      call(w.app, unassigned, 'GET', `/api/projects/${w.projectId}/attendance/${date}/day`),
      call(w.app, unassigned, 'PUT', `/api/projects/${w.projectId}/attendance/${date}`, { entries: [] }),
      call(w.app, unassigned, 'POST', `/api/projects/${w.projectId}/attendance/${date}/day`, {}),
    ];
    for (const res of await Promise.all(reads)) {
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json().code).toBe('PROJECT_FORBIDDEN');
    }
  });

  it('the assigned supervisor still reads their own site', async () => {
    const res = await call(w.app, w.supervisor, 'GET', `/api/projects/${w.projectId}/attendance?from=${date}&to=${date}`);
    expect(res.statusCode, res.body).toBe(200);
  });
});
