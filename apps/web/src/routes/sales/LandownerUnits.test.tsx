import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp } from '../../test-utils';
import type { UnitRow } from './types';

// Pass 7, 2.7: units kept for the landowners are shown as such and are never offered for booking.
const server = setupServer();
const project = { ...PROJECT, type: 'development' };
const base: UnitRow = {
  id: newId(), projectId: project.id, projectCode: project.code, projectName: project.name,
  block: 'L', floor: '1', unitNo: 'L-101', unitType: '2BHK', areaSqft: '1200.000', carpetAreaSqft: null,
  ratePaise: 400_000, otherChargesPaise: 0, listPricePaise: 480_000_000, facing: null, notes: null,
  status: 'available', bookingId: null, bookingNo: null, holdUntil: null, buyerName: null, agreementValuePaise: null,
  share: 'sale', landownerNote: null,
};
let units: UnitRow[];
let patches: Record<string, unknown>[];
let role: 'manager' | 'accountant';
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  units = [base];
  patches = [];
  role = 'manager';
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/projects', () => HttpResponse.json([project])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/units', () => HttpResponse.json(units)),
    http.patch('/api/units/' + base.id, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      units = [{ ...units[0]!, ...body } as UnitRow];
      return HttpResponse.json(units[0]);
    }),
  );
});

it('a landowner unit says so and cannot be booked', async () => {
  role = 'accountant';
  units = [{ ...base, share: 'landowner', landownerNote: 'Fictional allotment, schedule B' }];
  renderApp('/units?projectId=' + project.id);
  await userEvent.click(await screen.findByRole('button', { name: /Unit L-101, 2BHK, Available, landowners' share/ }));
  const drawer = within(await screen.findByRole('dialog', { name: 'Unit L-101' }));
  expect(drawer.getByText("Landowners' share. This unit is kept for the landowners and is not for sale.")).toBeTruthy();
  expect(drawer.getByText('Fictional allotment, schedule B')).toBeTruthy();
  expect(drawer.queryByRole('button', { name: /Book this unit/ })).toBeNull();
});

it('a manager marks an available unit as the landowners\' share', async () => {
  renderApp('/units?projectId=' + project.id);
  await userEvent.click(await screen.findByRole('button', { name: /Unit L-101/ }));
  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const form = within(await screen.findByRole('dialog', { name: 'Edit unit L-101' }));
  await userEvent.click(form.getByRole('checkbox', { name: /Keep for the landowners/ }));
  await userEvent.type(form.getByLabelText('Landowner note'), 'Fictional allotment');
  await userEvent.click(form.getByRole('button', { name: 'Save unit' }));
  await waitFor(() => expect(patches).toHaveLength(1));
  expect(patches[0]).toMatchObject({ share: 'landowner', landownerNote: 'Fictional allotment' });
});

it('counts only units for sale as available stock', async () => {
  units = [base, { ...base, id: newId(), unitNo: 'L-102', share: 'landowner' }];
  renderApp('/units?projectId=' + project.id);
  await screen.findByRole('button', { name: /Unit L-102/ });
  expect(screen.getByText("₹48 L at list price · 1 kept for the landowners")).toBeTruthy();
});
