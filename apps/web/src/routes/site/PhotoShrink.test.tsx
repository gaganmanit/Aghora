import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { PhotoPicker as DprPhotoPicker } from '../../components/PhotoPicker';
import { newId, PROJECT, user } from '../../test-fixtures';
import { testQueryClient } from '../../test-utils';
import { GroupPhoto } from './GroupPhoto';
import { PhotoPicker as SitePhotoPicker } from './parts';

vi.mock('../../components/shrinkPhoto', () => ({
  shrinkPhoto: vi.fn(async (f: File) => new File(['small'], `shrunk-${f.name}`, { type: 'image/jpeg' })),
}));
vi.mock('../../geolocation', () => ({ currentPosition: async () => ({}) }));

const server = setupServer(),
  me = user('supervisor'),
  day = '2026-12-22';
const camera = () => new File([new Uint8Array(4096)], 'IMG_2041.jpg', { type: 'image/jpeg' });
let uploaded: string[];

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  uploaded = [];
});

it('DPR photo is shrunk before upload', async () => {
  const onChange = vi.fn();
  render(<DprPhotoPicker photos={[]} onChange={onChange} />);
  await userEvent.upload(screen.getByLabelText(/Take a photo/), camera());
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(onChange.mock.calls[0]![0].map((f: File) => f.name)).toEqual(['shrunk-IMG_2041.jpg']);
});

it('site photo (asset check-in, wastage) is shrunk before it is kept', async () => {
  const onChange = vi.fn();
  render(<SitePhotoPicker files={[]} onChange={onChange} />);
  await userEvent.upload(screen.getByLabelText(/Take a photo/), camera());
  await waitFor(() => expect(onChange).toHaveBeenCalled());
  expect(onChange.mock.calls[0]![0].map((f: File) => f.name)).toEqual(['shrunk-IMG_2041.jpg']);
});

it('group photo is shrunk before upload', async () => {
  const sup = { ...me, projectIds: [PROJECT.id] };
  const dayId = newId();
  server.use(
    http.get('/api/me', () => HttpResponse.json(sup)),
    http.get('/api/projects/:id/attendance/:date/day', () => HttpResponse.json({ day: null })),
    http.post('/api/projects/:id/attendance/:date/day', () =>
      HttpResponse.json({ day: { id: dayId, projectId: PROJECT.id, date: day, lat: null, lng: null, note: null, open: true, attachments: [] } }),
    ),
    http.post('/api/files', () => HttpResponse.json({ id: newId(), filename: 'photo.jpg', mime: 'image/jpeg', size: 5, uploadedBy: sup.id, at: new Date().toISOString() }, { status: 201 })),
  );
  // What goes into the upload form (the body itself is not read back in this test).
  const append = FormData.prototype.append;
  vi.spyOn(FormData.prototype, 'append').mockImplementation(function (this: FormData, name: string, value: string | Blob, filename?: string) {
    if (name === 'file' && value instanceof File) uploaded.push(value.name);
    const add = append as (...args: unknown[]) => void;
    return filename === undefined ? add.call(this, name, value) : add.call(this, name, value, filename);
  });
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, sup);
  render(
    <QueryClientProvider client={qc}>
      <GroupPhoto projectId={PROJECT.id} date={day} canMark />
    </QueryClientProvider>,
  );
  await userEvent.upload(await screen.findByLabelText('Group photos'), camera());
  await waitFor(() => expect(uploaded).toEqual(['shrunk-IMG_2041.jpg']));
});
