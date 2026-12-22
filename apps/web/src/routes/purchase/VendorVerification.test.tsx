import { act, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { makeRouter } from '../../router';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { vendorKey, type VendorProfile, type VendorVisit } from './types';

const server = setupServer();
const owner = user('owner');
const id = newId(), revision = newId(), freshRevision = newId(), visitId = newId();
const photo = new File(['fictional photo'], 'fictional-yard.png', { type: 'image/png' });
const attachment = { id: newId(), filename: photo.name, mime: photo.type, size: photo.size, uploadedBy: owner.id, at: '2026-12-12T10:00:00Z' };
let profile: VendorProfile;
let created: Record<string, unknown>[];
let recorded: number, discarded: number, uploads: number;
const visit = (status: VendorVisit['status'] = 'draft'): VendorVisit => ({ id: visitId, vendorId: id, outcome: 'verified', note: 'Fictional visit notes', lat: 23.25, lng: 77.4, accuracyM: 5, status, createdBy: owner.id, createdByName: owner.name, createdByRole: owner.role, createdAt: '2026-12-12T10:00:00Z', recordedAt: status === 'posted' ? '2026-12-12T10:01:00Z' : null, attachments: [attachment] });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, 'geolocation'); });
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  created = []; recorded = 0; discarded = 0; uploads = 0;
  profile = { id, name: 'Fictional original vendor', tradeName: null, gstin: '23ABCDE1234F1Z5', pan: null, stateCode: '23', phone: null, address: 'Fictional original yard', bank: null, creditDays: 30, verificationStatus: 'unverified', verificationRevision: revision, verificationId: null, active: true, verification: null, verifications: [], items: [], orders: { issued: 0, openValuePaise: 0 } };
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (success: PositionCallback) => success({ coords: { latitude: 23.25, longitude: 77.4, accuracy: 5 } } as GeolocationPosition) } });
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/vendors/' + id, () => HttpResponse.json(profile)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find(row => row.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.post('/api/vendors/' + id + '/verifications', async ({ request }) => { created.push(await request.json() as Record<string, unknown>); return HttpResponse.json({ id: visitId }, { status: 201 }); }),
    http.post('/api/files', () => { uploads++; return HttpResponse.json(attachment, { status: 201 }); }),
    http.get('/api/files/:id', () => new HttpResponse(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } })),
    http.post('/api/vendor-verifications/' + visitId + '/record', () => { recorded++; return HttpResponse.json({ ...profile, verificationStatus: 'verified', verificationId: visitId, verification: visit('posted'), verifications: [visit('posted')] }); }),
    http.post('/api/vendor-verifications/' + visitId + '/discard', () => { discarded++; return HttpResponse.json({}); }),
  );
});
async function open() {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/vendors/' + id] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Record visit' }));
  const drawer = await screen.findByRole('dialog', { name: 'Record a visit' });
  await userEvent.upload(within(drawer).getByLabelText(/Take a photo/), photo);
  await userEvent.click(within(drawer).getByRole('button', { name: "Use this phone's location" }));
  await userEvent.type(within(drawer).getByLabelText('Note (optional)'), 'Fictional visit notes');
  return { qc, drawer };
}

it.each(['create', 'record'] as const)('pins the visit opening revision and recovers a stale %s without discarding or reusing evidence', async step => {
  const { qc, drawer } = await open();
  profile = { ...profile, verificationRevision: freshRevision, name: 'Fictional updated vendor', address: 'Fictional changed yard' };
  qc.setQueryData(vendorKey(id), profile);
  const stale = () => HttpResponse.json({ code: 'VENDOR_VERIFICATION_STALE', message: 'The vendor changed after this visit started.' }, { status: 409 });
  if (step === 'create') server.use(http.post('/api/vendors/' + id + '/verifications', async ({ request }) => { created.push(await request.json() as Record<string, unknown>); return stale(); }));
  else server.use(http.post('/api/vendor-verifications/' + visitId + '/record', () => { recorded++; return stale(); }));
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  await within(drawer).findByText('Vendor details changed');
  expectEachMessageOnce(screen.getByRole('dialog', { name: 'Record a visit' }));
  expect(created[0]).toMatchObject({ expectedVerificationRevision: revision });
  expect(discarded).toBe(0);
  expect(created).toHaveLength(1);
  expect(uploads).toBe(step === 'record' ? 1 : 0);
  expect(within(drawer).queryByRole('button', { name: 'Mark verified' })).toBeNull();
  expect(within(drawer).getByLabelText('Note (optional)')).toHaveProperty('value', 'Fictional visit notes');
  await userEvent.click(within(drawer).getByRole('button', { name: 'Review updated vendor' }));
  expect(await within(drawer).findByText('Fictional updated vendor')).toBeTruthy();
  await userEvent.click(within(drawer).getByRole('button', { name: 'Start a fresh visit' }));
  expect(within(drawer).getByLabelText('Note (optional)')).toHaveProperty('value', '');
  expect(within(drawer).queryByText('Location captured')).toBeNull();
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  expect(created).toHaveLength(1);
  expect(await within(drawer).findByText('Add a photo before marking the vendor verified.')).toBeTruthy();
  await userEvent.click(within(drawer).getByText('Earlier visit entries'));
  expect(within(drawer).getByText('Fictional visit notes')).toBeTruthy();
  expect(within(drawer).getByRole('img', { name: 'Earlier visit photo 1' })).toBeTruthy();
  const freshId = newId();
  server.use(
    http.post('/api/vendors/' + id + '/verifications', async ({ request }) => { created.push(await request.json() as Record<string, unknown>); return HttpResponse.json({ id: freshId }, { status: 201 }); }),
    http.post('/api/vendor-verifications/' + freshId + '/record', () => { recorded++; return HttpResponse.json({ ...profile, verificationStatus: 'verified' }); }),
  );
  await userEvent.upload(within(drawer).getByLabelText(/Take a photo/), new File(['new fictional photo'], 'fresh-yard.png', { type: 'image/png' }));
  await userEvent.click(within(drawer).getByRole('button', { name: "Use this phone's location" }));
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(created).toHaveLength(2);
  expect(created[1]).toMatchObject({ expectedVerificationRevision: freshRevision, note: null });
  expect(uploads).toBe(step === 'record' ? 2 : 1);
  expect(discarded).toBe(0);
});

it('keeps a created visit after an upload fails and blocks a second attempt until review', async () => {
  server.use(http.post('/api/files', () => { uploads++; return new HttpResponse(null, { status: 503 }); }));
  const { drawer } = await open();
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  await within(drawer).findByRole('button', { name: 'Review updated vendor' });
  expect(discarded).toBe(0);
  expect(recorded).toBe(0);
  expect(created).toHaveLength(1);
  expect(within(drawer).queryByRole('button', { name: 'Mark verified' })).toBeNull();
});

it('checks a lost record response by reading the vendor and leaves its recorded visit intact', async () => {
  server.use(http.post('/api/vendor-verifications/' + visitId + '/record', () => {
    recorded++;
    profile = { ...profile, verificationStatus: 'verified', verificationId: visitId, verification: visit('posted'), verifications: [visit('posted')] };
    return HttpResponse.error();
  }));
  const { drawer } = await open();
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  await userEvent.click(await within(drawer).findByRole('button', { name: 'Check visit result' }));
  expect(await within(drawer).findByText('Visit recorded')).toBeTruthy();
  expectEachMessageOnce(screen.getByRole('dialog', { name: 'Record a visit' }));
  expect(discarded).toBe(0);
  expect(recorded).toBe(1);
  expect(created).toHaveLength(1);
  expect(within(drawer).queryByRole('button', { name: 'Mark verified' })).toBeNull();
});

it('supports an older API without a revision and keeps normal successful recording', async () => {
  delete profile.verificationRevision;
  const { drawer } = await open();
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(created).toHaveLength(1);
  expect(created[0]).not.toHaveProperty('expectedVerificationRevision');
  expect(recorded).toBe(1);
  expect(discarded).toBe(0);
});


it('keeps the previous entries if reviewing the changed vendor fails', async () => {
  const { drawer } = await open();
  server.use(http.post('/api/vendors/' + id + '/verifications', () => HttpResponse.json({ code: 'VENDOR_VERIFICATION_STALE', message: 'Vendor changed.' }, { status: 409 })));
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  server.use(http.get('/api/vendors/' + id, () => new HttpResponse(null, { status: 503 })));
  await userEvent.click(await within(drawer).findByRole('button', { name: 'Review updated vendor' }));
  expect(await within(drawer).findByRole('button', { name: 'Review updated vendor' })).toBeTruthy();
  expect(within(drawer).queryByRole('button', { name: 'Start a fresh visit' })).toBeNull();
  expect(within(drawer).getByLabelText('Note (optional)')).toHaveProperty('value', 'Fictional visit notes');
  expect(discarded).toBe(0);
});

it('presents retained drafts as visits awaiting review without claiming the vendor is verified', async () => {
  profile = { ...profile, verifications: [visit()] };
  const { drawer } = await open();
  expect(screen.getByText('Visits awaiting review (1)')).toBeTruthy();
  expect(screen.getByText('Draft visit by ' + owner.name)).toBeTruthy();
  expect(screen.queryByText('Verified by ' + owner.name)).toBeNull();
  expect(within(drawer).getByRole('button', { name: 'Mark verified' })).toBeTruthy();
  expect(recorded).toBe(0);
});


it('shows only the masked bank identity both at visit start and after reviewing changes', async () => {
  profile = { ...profile, bank: { accountNo: '123456789876', ifsc: 'HDFC0001234', bankName: 'Fictional initial bank', accountName: 'Fictional first payee' } };
  const { drawer } = await open();
  expect(within(drawer).getByText('A/c ••••9876')).toBeTruthy();
  expect(drawer.textContent).toContain('Fictional first payee');
  expect(drawer.textContent).toContain('HDFC0001234');
  expect(drawer.textContent).not.toContain('123456789876');
  profile = { ...profile, verificationRevision: freshRevision, bank: { accountNo: '987654324321', ifsc: 'ICIC0004321', bankName: 'Fictional changed bank', accountName: 'Fictional current payee' } };
  server.use(http.post('/api/vendors/' + id + '/verifications', () => HttpResponse.json({ code: 'VENDOR_VERIFICATION_STALE', message: 'Vendor changed.' }, { status: 409 })));
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  await userEvent.click(await within(drawer).findByRole('button', { name: 'Review updated vendor' }));
  expect(await within(drawer).findByText('A/c ••••4321')).toBeTruthy();
  expect(drawer.textContent).toContain('ICIC0004321');
  expect(drawer.textContent).toContain('Fictional changed bank');
  expect(drawer.textContent).toContain('Fictional current payee');
  expect(drawer.textContent).not.toContain('987654324321');
});

it('ignores a delayed location from the earlier visit after starting a fresh one', async () => {
  const { drawer } = await open();
  let complete!: PositionCallback;
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (success: PositionCallback) => { complete = success; } } });
  await userEvent.click(within(drawer).getByRole('button', { name: 'Capture again' }));
  profile = { ...profile, verificationRevision: freshRevision };
  server.use(http.post('/api/vendors/' + id + '/verifications', () => HttpResponse.json({ code: 'VENDOR_VERIFICATION_STALE', message: 'Vendor changed.' }, { status: 409 })));
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  await userEvent.click(await within(drawer).findByRole('button', { name: 'Review updated vendor' }));
  await userEvent.click(await within(drawer).findByRole('button', { name: 'Start a fresh visit' }));
  await act(async () => { complete({ coords: { latitude: 24, longitude: 78, accuracy: 9 } } as GeolocationPosition); });
  expect(within(drawer).queryByText('Location captured')).toBeNull();
  expect(within(drawer).getByRole('button', { name: "Use this phone's location" })).toBeTruthy();
});

it('keeps a short bank account identifier fully masked in the visit and profile', async () => {
  profile = { ...profile, bank: { accountNo: '7654', ifsc: 'TEST0000000' } };
  const { drawer } = await open();
  expect(drawer.textContent).toContain('A/c ••••');
  expect(document.body.textContent).not.toContain('••••7654');
});

it('uploads the shrunk photo', async () => {
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close: () => {} })));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ drawImage: () => {} }) as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb) {
    cb(new Blob([`${this.width}x${this.height}`], { type: 'image/jpeg' }));
  });
  // The file handed to the upload's form data.
  const sent: File[] = [];
  const append = FormData.prototype.append as (name: string, value: string | Blob, filename?: string) => void;
  vi.spyOn(FormData.prototype, 'append').mockImplementation(function (this: FormData, name: string, value: string | Blob, filename?: string) {
    if (name === 'file') sent.push(value as File);
    if (filename === undefined) append.call(this, name, value);
    else append.call(this, name, value, filename);
  });
  server.use(
    http.post('/api/files', () => {
      return HttpResponse.json(attachment, { status: 201 });
    }),
  );
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: ['/vendors/' + id] }));
  render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Record visit' }));
  const drawer = await screen.findByRole('dialog', { name: 'Record a visit' });
  await userEvent.upload(within(drawer).getByLabelText(/Take a photo/), new File([new Uint8Array(2048)], 'IMG_2.jpg', { type: 'image/jpeg' }));
  await userEvent.click(within(drawer).getByRole('button', { name: "Use this phone's location" }));
  await userEvent.click(within(drawer).getByRole('button', { name: 'Mark verified' }));
  await waitFor(() => expect(recorded).toBe(1));
  vi.unstubAllGlobals();
  expect(sent).toHaveLength(1);
  expect(sent[0]!.name).toBe('IMG_2.jpg');
  expect(sent[0]!.type).toBe('image/jpeg');
  expect(await sent[0]!.text()).toBe('1600x1200');
});
