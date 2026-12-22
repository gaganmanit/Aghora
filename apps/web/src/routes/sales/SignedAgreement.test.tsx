import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { api, apiBlob, ApiError } from '../../api';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { SignedAgreementCard, SignedAgreementDialog, SignedDownloadButton } from './SignedAgreement';
import { todayIst } from '../../workflow';
import type { BookingDetail } from './types';

const booking = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'turnkey',
  stage: 'pre_booking',
  bookingDate: todayIst(),
  agreementDate: null,
  quotationId: '00000000-0000-4000-8000-000000000002',
  quotation: { id: '00000000-0000-4000-8000-000000000002', docNo: 'QT/26-27/1', version: 2, builtUpSqft: '2000' },
  client: { name: 'Sample client' },
  tier: 'premium',
  agreementValuePaise: 342000000,
  agreementRevision: 3,
} as BookingDetail;
vi.mock('../../api', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api')>();
  return { ...original, api: vi.fn(), apiBlob: vi.fn() };
});
beforeEach(() => vi.clearAllMocks());

it('requires both signatures and their dates before recording an uploaded signed PDF', async () => {
  const u = userEvent.setup();
  const done = vi.fn();
  vi.mocked(api).mockResolvedValue({ ...booking, stage: 'booked' });
  renderWithQuery(<SignedAgreementDialog booking={booking} onClose={() => {}} onDone={done} />);
  const submit = screen.getByRole('button', { name: 'Record signed agreement' });
  expect(submit).toHaveProperty('disabled', true);
  await u.type(screen.getByLabelText('Aghora signatory'), 'Sample partner');
  fireEvent.change(screen.getByLabelText('Client signed on'), { target: { value: todayIst() } });
  fireEvent.change(screen.getByLabelText('Aghora signed on'), { target: { value: todayIst() } });
  await u.upload(
    screen.getByLabelText('Signed agreement PDF'),
    new File(['%PDF-1.7\nfixture'], 'signed-agreement.pdf', { type: 'application/pdf' }),
  );
  expect(submit).toHaveProperty('disabled', true);
  await u.click(screen.getByLabelText('I checked the Client’s signature on this copy'));
  expect(submit).toHaveProperty('disabled', true);
  await u.click(screen.getByLabelText('I checked Aghora’s signature on this copy'));
  await u.click(submit);
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  const sent = vi.mocked(api).mock.calls[0]![1]!.body as FormData;
  expect(Array.from(sent.keys()).at(-1)).toBe('file');
  expect(Object.fromEntries(sent)).toMatchObject({
    clientSigner: 'Sample client',
    aghoraSigner: 'Sample partner',
    clientSignedOn: todayIst(),
    aghoraSignedOn: todayIst(),
    clientConfirmed: 'true',
    aghoraConfirmed: 'true',
    quotationId: booking.quotationId,
    quotationVersion: '2',
    agreementRevision: '3',
    tier: 'premium',
    taxablePaise: '342000000',
  });
  expect((sent.get('file') as File).name).toBe('signed-agreement.pdf');
});

it('retains verification details and the selected copy after a server rejection', async () => {
  const u = userEvent.setup();
  const done = vi.fn();
  vi.mocked(api).mockRejectedValue(new ApiError(409, 'AGREEMENT_CHANGED', 'Review the current agreement revision'));
  renderWithQuery(<SignedAgreementDialog booking={booking} onClose={() => {}} onDone={done} />);
  await u.type(screen.getByLabelText('Aghora signatory'), 'Sample partner');
  for (const field of ['Client signed on', 'Aghora signed on'])
    fireEvent.change(screen.getByLabelText(field), { target: { value: todayIst() } });
  await u.upload(screen.getByLabelText('Signed agreement PDF'), new File(['%PDF-1.7'], 'signed-agreement.pdf', { type: 'application/pdf' }));
  await u.click(screen.getByLabelText('I checked the Client’s signature on this copy'));
  await u.click(screen.getByLabelText('I checked Aghora’s signature on this copy'));
  await u.click(screen.getByRole('button', { name: 'Record signed agreement' }));
  expect(await screen.findByText('Review the current agreement revision')).toBeTruthy();
  expect(screen.getByLabelText('Aghora signatory')).toHaveProperty('value', 'Sample partner');
  expect((screen.getByLabelText('Signed agreement PDF') as HTMLInputElement).files?.[0]?.name).toBe('signed-agreement.pdf');
  expect(done).not.toHaveBeenCalled();
});

it('identifies an older recorded agreement whose signed copy has not been retained', () => {
  renderWithQuery(<SignedAgreementCard booking={{ ...booking, stage: 'booked', agreementDate: todayIst() }} />);
  expect(screen.getByText('Signed copy not on file')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Download signed PDF' })).toBeNull();
});

it('requires the file and affected signature to be checked again when verification details change', async () => {
  const u = userEvent.setup();
  renderWithQuery(<SignedAgreementDialog booking={booking} onClose={() => {}} onDone={() => {}} />);
  await u.click(screen.getByLabelText('I checked the Client’s signature on this copy'));
  await u.click(screen.getByLabelText('I checked Aghora’s signature on this copy'));
  await u.type(screen.getByLabelText('Aghora signatory'), 'Partner');
  expect(screen.getByLabelText('I checked Aghora’s signature on this copy')).toHaveProperty('checked', false);
  expect(screen.getByLabelText('I checked the Client’s signature on this copy')).toHaveProperty('checked', true);
  await u.upload(screen.getByLabelText('Signed agreement PDF'), new File(['%PDF-1.7'], 'replacement.pdf', { type: 'application/pdf' }));
  expect(screen.getByLabelText('I checked the Client’s signature on this copy')).toHaveProperty('checked', false);
  expect(screen.getByLabelText('I checked Aghora’s signature on this copy')).toHaveProperty('checked', false);
});

it('shows signer attribution and keeps a PDF failure visible without claiming it downloaded', async () => {
  const u = userEvent.setup();
  vi.mocked(apiBlob).mockRejectedValue(new ApiError(409, 'FILE_INTEGRITY', 'The retained file could not be verified'));
  const proof = {
    id: '00000000-0000-4000-8000-000000000008',
    clientSigner: 'Sample client',
    aghoraSigner: 'Sample partner',
    clientSignedOn: todayIst(),
    aghoraSignedOn: todayIst(),
    recordedAt: '2026-12-11T21:00:00Z',
    recordedBy: 'owner',
    recorderName: 'Owner user',
    sha256: 'a'.repeat(64),
    bytes: 2000,
    agreementRevision: 3,
    quotationId: booking.quotationId!,
    quotationVersion: 2,
    tier: 'premium' as const,
    taxablePaise: 342000000,
  };
  renderWithQuery(<SignedAgreementCard booking={{ ...booking, stage: 'booked', agreementDate: todayIst(), signedAgreement: proof }} />);
  expect(screen.getByText(/checked by Owner user/).textContent).toContain('12 Dec 2026');
  expect(screen.getByText(/Agreement revision 3/)).toBeTruthy();
  await u.click(screen.getByRole('button', { name: 'Download signed PDF' }));
  expect(await screen.findByText('The retained file could not be verified')).toBeTruthy();
});

it('blocks a copy above 15 MB and dates that precede the booking', async () => {
  const u = userEvent.setup();
  renderWithQuery(<SignedAgreementDialog booking={{ ...booking, bookingDate: '2026-12-12' }} onClose={() => {}} onDone={() => {}} />);
  await u.type(screen.getByLabelText('Aghora signatory'), 'Sample partner');
  for (const label of ['Client signed on', 'Aghora signed on'])
    fireEvent.change(screen.getByLabelText(label), { target: { value: '2026-12-11' } });
  const file = new File(['%PDF-1.7'], 'too-large.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'size', { value: 15 * 1024 * 1024 + 1 });
  await u.upload(screen.getByLabelText('Signed agreement PDF'), file);
  expect(screen.getByText('Choose a PDF up to 15 MB.')).toBeTruthy();
  expect(screen.getByText(/The last signature cannot precede the booking/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Record signed agreement' })).toHaveProperty('disabled', true);
  expect(api).not.toHaveBeenCalled();
});

it('offers the retained signed PDF download independently on the agreement page', async () => {
  const u = userEvent.setup();
  vi.mocked(apiBlob).mockRejectedValue(new ApiError(503, 'FILE_UNAVAILABLE', 'The signed PDF is temporarily unavailable'));
  renderWithQuery(<SignedDownloadButton bookingId={booking.id} bookingNo="BK/26-27/001" />);
  await u.click(screen.getByRole('button', { name: 'Download signed PDF' }));
  expect(await screen.findByText('The signed PDF is temporarily unavailable')).toBeTruthy();
  expect(apiBlob).toHaveBeenCalledWith('/api/bookings/' + booking.id + '/signed-agreement');
});

// Code check 14 Dec, M-8: an owner can withdraw a wrong upload; the file stays on record.
const recorded = {
  id: '00000000-0000-4000-8000-000000000009',
  clientSigner: 'Sample client',
  aghoraSigner: 'Sample partner',
  clientSignedOn: todayIst(),
  aghoraSignedOn: todayIst(),
  recordedAt: '2026-12-11T21:00:00Z',
  recordedBy: 'owner',
  recorderName: 'Owner user',
  sha256: 'b'.repeat(64),
  bytes: 2000,
  agreementRevision: 3,
  quotationId: booking.quotationId!,
  quotationVersion: 2,
  tier: 'premium' as const,
  taxablePaise: 342000000,
};

it('lets an owner withdraw a wrong upload with a reason, and hides the action from others', async () => {
  const u = userEvent.setup();
  const changed = vi.fn();
  vi.mocked(api).mockResolvedValue({ ...booking, stage: 'booked', signedAgreement: null });
  const signed = { ...booking, stage: 'booked' as const, agreementDate: todayIst(), signedAgreement: recorded };
  const view = renderWithQuery(<SignedAgreementCard booking={signed} />);
  expect(screen.queryByRole('button', { name: 'Withdraw wrong upload' })).toBeNull();
  view.unmount();
  renderWithQuery(<SignedAgreementCard booking={signed} canWithdraw onChanged={changed} />);
  await u.click(screen.getByRole('button', { name: 'Withdraw wrong upload' }));
  const confirm = screen.getByRole('button', { name: 'Withdraw this copy' });
  expect(confirm).toHaveProperty('disabled', true);
  await u.type(screen.getByLabelText('Why is this the wrong file?'), 'Bad');
  expect(confirm).toHaveProperty('disabled', true);
  await u.type(screen.getByLabelText('Why is this the wrong file?'), ': unsigned draft uploaded');
  await u.click(confirm);
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(vi.mocked(api)).toHaveBeenCalledWith(`/api/bookings/${booking.id}/signed-agreement/withdraw`, {
    method: 'POST', body: { reason: 'Bad: unsigned draft uploaded' },
  });
});

it('after a withdrawal, keeps the withdrawn copy listed and asks for the correct copy', async () => {
  const u = userEvent.setup();
  const record = vi.fn();
  const withdrawn = { ...recorded, reason: 'Unsigned draft uploaded', withdrawnBy: 'owner', withdrawnByName: 'Owner user', withdrawnAt: '2026-12-12T05:00:00Z' };
  renderWithQuery(<SignedAgreementCard booking={{ ...booking, stage: 'pre_booking', agreementDate: null, signedAgreement: null, withdrawnSignedAgreements: [withdrawn] }} canRecord onRecord={record} />);
  expect(screen.queryByRole('button', { name: 'Download signed PDF' })).toBeNull();
  expect(screen.getByText(/Unsigned draft uploaded/)).toBeTruthy();
  expect(screen.getByText(/Withdrawn by Owner user/)).toBeTruthy();
  await u.click(screen.getByRole('button', { name: 'Record signed copy' }));
  expect(record).toHaveBeenCalledOnce();
});

// Pass 7, 2.1: withdrawing the last copy undoes the execution.
const withdrawnCopy = { ...recorded, reason: 'Unsigned draft uploaded', withdrawnBy: 'owner', withdrawnByName: 'Owner user', withdrawnAt: '2026-12-12T05:00:00Z' };

it('after withdrawing the last copy the page says the agreement is waiting', () => {
  renderWithQuery(<SignedAgreementCard booking={{ ...booking, stage: 'pre_booking', agreementDate: null, signedAgreement: null, withdrawnSignedAgreements: [withdrawnCopy] }} canRecord onRecord={() => {}} />);
  expect(screen.getByText('Waiting for the signed agreement')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Record signed copy' })).toBeTruthy();
});

it('paid commission warning is shown once', () => {
  const paid = {
    ...booking, stage: 'pre_booking' as const, agreementDate: null, signedAgreement: null, withdrawnSignedAgreements: [withdrawnCopy],
    channelPartner: { id: 'p1', name: 'Fictional Realty', firmName: null, phone: '9800000000' },
    commission: { netPaise: 1666000, status: 'paid' } as BookingDetail['commission'],
    warnings: ['COMMISSION_ALREADY_PAID' as const],
  };
  const { container } = renderWithQuery(<SignedAgreementCard booking={paid} canRecord onRecord={() => {}} />);
  const text = 'Commission of ₹16,660.00 was already paid to Fictional Realty. If this sale does not go ahead, recover it from the partner.';
  expect(screen.getAllByText(text)).toHaveLength(1);
  expectEachMessageOnce(container);
});
