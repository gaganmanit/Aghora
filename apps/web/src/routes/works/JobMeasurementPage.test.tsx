import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { ERROR_MESSAGES } from '@aghora/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { serveShell, sheet } from './worksFixtures';

/** Pass 12, 1.4 and 1.5: one client measurement sheet, verified, then signed by the client. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const COMPANY = { companyName: 'Aghora Buildcon', companyAddress: 'Plot 7, Shivaji Nagar, Bhopal', companyGstin: '23AAAFA1234B1Z9' };

describe('a client measurement sheet (Pass 12, 1.5)', () => {
  it('Not signed by client until the copy is filed', async () => {
    serveShell(server);
    const verified = sheet({ docNo: 'JM/26-27/00004', status: 'posted', verifiedAt: '2026-12-24T10:00:00.000Z', company: COMPANY });
    const docId = newId();
    let filedMeta: Record<string, unknown> | null = null;
    let signedWith: unknown = null;
    let current = verified;
    server.use(
      http.get('/api/job-measurements/:id', () => HttpResponse.json(current)),
      http.post('/api/dms/documents', () => HttpResponse.json({ id: docId }, { status: 201 })),
      http.post('/api/job-measurements/:id/signed-copy', async ({ request }) => {
        signedWith = await request.json();
        current = { ...verified, signedDocumentId: docId, signedDocumentTitle: 'Signed measurement JM/26-27/00004', signedAt: '2026-12-25T06:00:00.000Z', signedBy: newId() };
        return HttpResponse.json(current);
      }),
    );
    // The multipart body is not read in the handler; the meta part is caught as the form is built.
    const append = FormData.prototype.append;
    vi.spyOn(FormData.prototype, 'append').mockImplementation(function (this: FormData, ...args: Parameters<FormData['append']>) {
      if (args[0] === 'meta') filedMeta = JSON.parse(String(args[1]));
      return (append as (...a: unknown[]) => void).apply(this, args);
    });
    const { container } = renderApp(`/job-measurements/${verified.id}`);
    expect(await screen.findByRole('heading', { name: 'Measurement JM/26-27/00004' })).toBeTruthy();
    expect(screen.getByText('Not signed by client')).toBeTruthy();
    // A supervisor is never offered the rates.
    expect(screen.queryByLabelText('Show rates')).toBeNull();
    expect(screen.getByRole('button', { name: 'Measurement sheet (PDF)' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'File the signed copy' }));
    const dialog = await screen.findByRole('dialog', { name: "File the client's signed copy" });
    await userEvent.upload(within(dialog).getByLabelText('Photo of the signed sheet'), new File(['x'], 'signed.jpg', { type: 'image/jpeg' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'File signed copy' }));
    expect(await screen.findByText('Signed by client')).toBeTruthy();
    expect(screen.queryByText('Not signed by client')).toBeNull();
    expect(filedMeta).toMatchObject({ category: 'project', projectId: verified.projectId, folder: 'Measurements', title: 'Signed measurement JM/26-27/00004' });
    expect(signedWith).toEqual({ documentId: docId });
    expect(container.textContent).not.toContain('₹');
    expectEachMessageOnce(container);
  });

  it('the office may print rates, and a refused copy is said once', async () => {
    serveShell(server, 'manager');
    const verified = sheet({ docNo: 'JM/26-27/00005', status: 'posted', company: COMPANY });
    server.use(
      http.get('/api/job-measurements/:id', () => HttpResponse.json(verified)),
      http.get('/api/bookings/:id/job-lines', () => HttpResponse.json([])),
      http.post('/api/dms/documents', () => HttpResponse.json({ id: newId() }, { status: 201 })),
      http.post('/api/job-measurements/:id/signed-copy', () => HttpResponse.json({ code: 'SIGNED_COPY_NOT_FILED', message: ERROR_MESSAGES.SIGNED_COPY_NOT_FILED }, { status: 422 })),
    );
    const { container } = renderApp(`/job-measurements/${verified.id}`);
    await screen.findByRole('heading', { name: 'Measurement JM/26-27/00005' });
    // The office may print the rates.
    expect(screen.getByLabelText('Show rates')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'File the signed copy' }));
    const dialog = await screen.findByRole('dialog', { name: "File the client's signed copy" });
    await userEvent.upload(within(dialog).getByLabelText('Photo of the signed sheet'), new File(['x'], 'signed.jpg', { type: 'image/jpeg' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'File signed copy' }));
    await waitFor(() => expect(within(dialog).getByText(ERROR_MESSAGES.SIGNED_COPY_NOT_FILED)).toBeTruthy());
    expectEachMessageOnce(document.body);
    expect(container).toBeTruthy();
  });
});
