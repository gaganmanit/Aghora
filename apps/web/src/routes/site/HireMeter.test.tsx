import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { CONFLICT_MESSAGES, ERROR_MESSAGES } from '@aghora/shared';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

/** Pass 13, 1.4: the site records a JCB's meter readings with photos, at 390 px; never a rate. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const today = todayIst();
const jcb = {
  id: newId(), projectId: PROJECT.id, projectCode: PROJECT.code, partyId: newId(), partyName: 'Bhopal Earthmovers',
  description: 'JCB 3DX by the hour', qty: '1.000', onHire: '2026-12-01', offHire: null, expectedOffHire: null, note: null, daysOnHire: 26,
  meterKind: 'hour', hoursRecorded: '5.5', tripsRecorded: null, createdAt: '2026-12-01T05:00:00Z',
};
const firstLog = { id: newId(), hireId: jcb.id, date: '2026-12-02', meterStart: '1204.5', meterEnd: '1210.0', hours: '5.5', trips: null, idleHours: null, note: null, photosNeeded: 2, photoCount: 2, createdByName: 'Suresh' };
let posts: Array<Record<string, unknown>>;
let uploads: number;
let dayTaken: boolean;

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  posts = [];
  uploads = 0;
  dayTaken = false;
  server.use(
    http.get('/api/me', () => HttpResponse.json({ ...user('supervisor'), projectIds: [PROJECT.id] })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key))),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/equipment-hires', () => HttpResponse.json([jcb])),
    http.get(`/api/equipment-hires/${jcb.id}/meter`, () => HttpResponse.json([firstLog, ...(dayTaken ? [{ ...firstLog, id: newId(), date: today, meterStart: '1210.0', meterEnd: '1213.0', hours: '3.0' }] : [])])),
    http.post(`/api/equipment-hires/${jcb.id}/meter`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      posts.push(body);
      if (dayTaken) return HttpResponse.json({ code: 'METER_DAY_RECORDED', message: CONFLICT_MESSAGES.METER_DAY_RECORDED }, { status: 409 });
      dayTaken = true;
      return HttpResponse.json({ ...firstLog, id: newId(), date: body.date, meterStart: body.meterStart, meterEnd: body.meterEnd, hours: '3.0', photoCount: 0 }, { status: 201 });
    }),
    http.post('/api/files', () => {
      uploads++;
      return HttpResponse.json({ id: newId(), filename: 'm.jpg', mime: 'image/jpeg', size: 10, uploadedBy: 'me', at: '2026-12-20T05:00:00Z' }, { status: 201 });
    }),
  );
});

it('asks for both readings and two photos, refuses end below start, then saves with the photos', async () => {
  const { container } = renderApp('/assets/hired');
  await userEvent.click((await screen.findAllByRole('button', { name: 'Meter: JCB 3DX by the hour' }))[0]!);
  const dialog = await screen.findByRole('dialog', { name: 'Meter and trips' });
  expect(await within(dialog).findByText('5.5 h')).toBeTruthy();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save reading' }));
  expect(within(dialog).getByText('Enter the reading at the start of the day')).toBeTruthy();
  expect(within(dialog).getByText('Add a photo of the meter at the start and at the end.')).toBeTruthy();
  expectEachMessageOnce(container);

  await userEvent.type(within(dialog).getByLabelText(/^Meter at start/), '1210.0');
  await userEvent.type(within(dialog).getByLabelText(/^Meter at end/), '1209.0');
  expect(within(dialog).getByText(ERROR_MESSAGES.METER_END_BELOW_START)).toBeTruthy();
  await userEvent.clear(within(dialog).getByLabelText(/^Meter at end/));
  await userEvent.type(within(dialog).getByLabelText(/^Meter at end/), '1213.0');
  expect(within(dialog).getByText('3.0 hours worked')).toBeTruthy();
  await userEvent.upload(within(dialog).getByLabelText(/Take a photo/), [new File(['a'], 'start.jpg', { type: 'image/jpeg' }), new File(['b'], 'end.jpg', { type: 'image/jpeg' })]);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save reading' }));
  await waitFor(() => expect(uploads).toBe(2));
  expect(posts).toEqual([expect.objectContaining({ date: today, meterStart: '1210.0', meterEnd: '1213.0', requestId: expect.any(String) })]);
  expect(posts[0]).not.toHaveProperty('ratePaise');
  expect(container.textContent).not.toContain('₹');
  expectEachMessageOnce(container);
});

it('a second reading for the day says so once, and Open shows the saved one', async () => {
  dayTaken = true;
  const { container } = renderApp('/assets/hired');
  await userEvent.click((await screen.findAllByRole('button', { name: 'Meter: JCB 3DX by the hour' }))[0]!);
  const dialog = await screen.findByRole('dialog', { name: 'Meter and trips' });
  await userEvent.type(within(dialog).getByLabelText(/^Meter at start/), '1213.0');
  await userEvent.type(within(dialog).getByLabelText(/^Meter at end/), '1214.0');
  await userEvent.upload(within(dialog).getByLabelText(/Take a photo/), [new File(['a'], 's.jpg', { type: 'image/jpeg' }), new File(['b'], 'e.jpg', { type: 'image/jpeg' })]);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save reading' }));
  expect(await within(dialog).findByText(CONFLICT_MESSAGES.METER_DAY_RECORDED)).toBeTruthy();
  expectEachMessageOnce(container);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Open' }));
  const current = dialog.querySelector('[aria-current="true"]');
  expect(current?.textContent).toContain('1210.0 to 1213.0');
  expect(uploads).toBe(0);
});
