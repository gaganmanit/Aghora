import { DESIGN_ROLES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PROJECT, SETTINGS, user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';
import { DESIGNS } from './registry';
import type { DesignState } from './types';

// Pass 9, 4.8 (research AN1, U4): a default dashboard per role; nobody is offered a design their role cannot use.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

let me: SessionUser;
let design: DesignState;
let puts: Array<{ url: string; body: unknown }>;
let roleDefaults: Record<string, string>;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  design = { userDesign: null, companyDefault: 'classic', effective: 'classic' };
  puts = [];
  roleDefaults = { manager: 'project-performance' };
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/dashboard/design', () => HttpResponse.json(design)),
    http.put('/api/dashboard/design/role-default', async ({ request }) => {
      const body = (await request.json()) as { role: string; designId: string | null };
      puts.push({ url: '/api/dashboard/design/role-default', body });
      if (body.designId) roleDefaults = { ...roleDefaults, [body.role]: body.designId };
      return HttpResponse.json(design);
    }),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json([...SETTINGS, { key: 'dashboard.role_defaults', value: roleDefaults }])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
  );
});

describe('a default dashboard per role', () => {
  it('each design declares the roles it serves, as the API checks them', () => {
    for (const d of DESIGNS) expect([...d.roles].sort()).toEqual([...DESIGN_ROLES[d.id]!].sort());
    expect(Object.keys(DESIGN_ROLES).sort()).toEqual(DESIGNS.map((d) => d.id).sort());
  });

  it('a supervisor picks only from the designs for their role', async () => {
    me = { ...user('supervisor'), projectIds: [PROJECT.id] };
    renderApp('/account');
    expect(await screen.findByRole('listitem', { name: 'Site day design' })).toBeTruthy();
    expect(screen.getByRole('listitem', { name: 'Classic design' })).toBeTruthy();
    expect(screen.queryByRole('listitem', { name: 'Month close design' })).toBeNull();
    expect(screen.queryByRole('listitem', { name: 'Supplier review design' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Dashboard by role' })).toBeNull();
  });

  it('the owner sets the design each role starts on', async () => {
    me = user('owner');
    const { container } = renderApp('/settings');
    const roles = within(await screen.findByRole('region', { name: 'Dashboard by role' }));
    const manager = (await roles.findByLabelText('Manager')) as HTMLSelectElement;
    await waitFor(() => expect(manager.value).toBe('project-performance'));
    const supervisor = roles.getByLabelText('Supervisor') as HTMLSelectElement;
    const offered = [...supervisor.options].map((o) => o.textContent);
    expect(offered).toContain('Site day');
    expect(offered).not.toContain('Month close');
    expect(offered[0]).toBe('Company default');
    await userEvent.selectOptions(supervisor, 'Site day');
    await waitFor(() => expect(puts).toEqual([{ url: '/api/dashboard/design/role-default', body: { role: 'supervisor', designId: 'site-day' } }]));
    await userEvent.selectOptions(manager, 'Company default');
    await waitFor(() => expect(puts[1]).toEqual({ url: '/api/dashboard/design/role-default', body: { role: 'manager', designId: null } }));
    // Every design stays in the owner's picker.
    for (const d of DESIGNS) expect(screen.getByRole('listitem', { name: `${d.name} design` })).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('a supervisor never lands on a design their role cannot use', async () => {
    me = { ...user('supervisor'), projectIds: [] };
    // The API passes over a company default the role cannot use; a preview link cannot reach it either.
    design = { userDesign: null, companyDefault: 'month-close', effective: 'classic' };
    server.use(http.get('/api/parties', () => HttpResponse.json([])));
    renderApp('/?design=supplier-review');
    expect(await screen.findByText('No sites assigned')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Supplier review' })).toBeNull();
  });
});
