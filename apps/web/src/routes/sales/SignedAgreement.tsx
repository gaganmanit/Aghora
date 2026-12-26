import { ERROR_MESSAGES, formatINR, TIER_LABEL } from '@aghora/shared';
import { useMutation } from '@tanstack/react-query';
import { Download, FileSignature, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { api, apiBlob, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, Checkbox, Dialog, Field, formatDate, Input, Textarea } from '../../components/ui';
import { todayIst } from '../../workflow';
import type { BookingDetail } from './types';

const MAX_SIGNED_BYTES = 15 * 1024 * 1024;

/** The server verifies the retained file fingerprint before returning its bytes. */
export function SignedDownloadButton({ bookingId, bookingNo }: { bookingId: string; bookingNo: string }) {
  const download = useMutation({
    mutationFn: async () => {
      const blob = await apiBlob(`/api/bookings/${bookingId}/signed-agreement`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `Aghora-Buildcon-Signed-Agreement-${bookingNo.replace(/[^a-zA-Z0-9-]/g, '-')}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    },
  });
  return (
    <div className="space-y-2">
      <Button variant="secondary" icon={Download} loading={download.isPending} onClick={() => download.mutate()}>
        Download signed PDF
      </Button>
      <ErrorBanner error={download.error} />
    </div>
  );
}

/**
 * An owner withdraws a wrongly uploaded signed copy, with a reason (code check 14 Dec, M-8).
 * The file stays on record; it only stops counting as the signed copy.
 */
function WithdrawDialog({ booking, onClose, onDone }: { booking: BookingDetail; onClose: () => void; onDone: (notice?: string) => void | Promise<void> }) {
  const [reason, setReason] = useState('');
  const ready = reason.trim().length >= 5;
  const withdraw = useMutation({
    mutationFn: () => api<BookingDetail>(`/api/bookings/${booking.id}/signed-agreement/withdraw`, { method: 'POST', body: { reason: reason.trim() } }),
    onSuccess: (saved) => onDone(saved.notice),
  });
  return (
    <Dialog
      title="Withdraw wrong upload?"
      size="md"
      icon={Undo2}
      description="Use this only when the uploaded PDF is the wrong file. It stays on record with your reason, but no longer counts as the signed copy. If it is the only copy, the booking waits for the signed agreement again and a partner’s commission cannot be paid until you record the correct copy."
      onClose={withdraw.isPending ? () => {} : onClose}
      footer={
        <>
          <Button variant="secondary" disabled={withdraw.isPending} onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={!ready} loading={withdraw.isPending} onClick={() => withdraw.mutate()}>Withdraw this copy</Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={withdraw.error} />
        <Field label="Why is this the wrong file?" required hint="At least 5 characters. Everyone who opens the booking sees this.">
          <Textarea aria-label="Why is this the wrong file?" value={reason} maxLength={500} rows={3} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

export function SignedAgreementCard({
  booking,
  canWithdraw = false,
  canRecord = false,
  onRecord,
  onChanged,
}: {
  booking: BookingDetail;
  /** Owners only. */
  canWithdraw?: boolean;
  canRecord?: boolean;
  onRecord?: () => void;
  onChanged?: (notice?: string) => void | Promise<void>;
}) {
  const proof = booking.signedAgreement;
  const withdrawn = booking.withdrawnSignedAgreements ?? [];
  const [withdrawing, setWithdrawing] = useState(false);
  const paid = booking.warnings?.includes('COMMISSION_ALREADY_PAID') && booking.commission;
  return (
    <Card title="Signed agreement" bodyClassName="space-y-3">
      {paid && (
        <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {ERROR_MESSAGES.COMMISSION_ALREADY_PAID(formatINR(paid.netPaise), booking.channelPartner?.name ?? 'the partner')}
        </p>
      )}
      {proof ? (
        <>
          <p className="text-sm text-slate-600">
            Recorded from the copy checked by {proof.recorderName} on {formatDate(todayIst(new Date(proof.recordedAt)))}.
          </p>
          <dl className="space-y-2 text-sm">
            <div>
              <dt className="text-slate-500">Client signatory</dt>
              <dd className="font-medium text-slate-900">
                {proof.clientSigner} · {formatDate(proof.clientSignedOn)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">For Aghora Buildcon</dt>
              <dd className="font-medium text-slate-900">
                {proof.aghoraSigner} · {formatDate(proof.aghoraSignedOn)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Agreement</dt>
              <dd>
                Quotation v{proof.quotationVersion}
                {proof.agreementRevision > 0 ? ' · Agreement revision ' + proof.agreementRevision : ''}
              </dd>
            </div>
          </dl>
          <SignedDownloadButton bookingId={booking.id} bookingNo={booking.bookingNo} />
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer">File fingerprint</summary>
            <p className="mt-2 break-all font-mono">SHA-256 · {proof.sha256}</p>
            <p className="mt-1">{proof.bytes.toLocaleString('en-IN')} bytes</p>
          </details>
          {canWithdraw && (
            <Button variant="secondary" icon={Undo2} onClick={() => setWithdrawing(true)}>
              Withdraw wrong upload
            </Button>
          )}
        </>
      ) : withdrawn.length > 0 ? (
        <>
          <p className="text-sm font-medium text-slate-800">Waiting for the signed agreement</p>
          <p className="text-sm text-slate-600">
            The uploaded PDF was the wrong file and was withdrawn. The booking is not executed until the correct signed copy is recorded. The client’s scope stays reserved.
          </p>
          {canRecord && onRecord && (
            <Button icon={FileSignature} onClick={onRecord}>
              Record signed copy
            </Button>
          )}
        </>
      ) : booking.agreementDate ? (
        <>
          <p className="text-sm font-medium text-slate-800">Signed copy not on file</p>
          <p className="text-sm text-slate-600">
            Agreement date recorded as {formatDate(booking.agreementDate)}. The original signed copy has not been retained here.
          </p>
        </>
      ) : (
        <p className="text-sm text-slate-600">
          Both parties sign the agreement, then an owner or manager records their names, dates and signed PDF here.
        </p>
      )}
      {withdrawn.length > 0 && (
        <details className="text-xs text-slate-500">
          <summary className="cursor-pointer">Withdrawn uploads ({withdrawn.length})</summary>
          <ul className="mt-2 space-y-2">
            {withdrawn.map((w) => (
              <li key={w.id}>
                <p className="text-slate-700">“{w.reason}”</p>
                <p>
                  Withdrawn by {w.withdrawnByName} on {formatDate(todayIst(new Date(w.withdrawnAt)))} · uploaded by {w.recorderName}
                </p>
                <p className="break-all font-mono">SHA-256 · {w.sha256}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {withdrawing && (
        <WithdrawDialog
          booking={booking}
          onClose={() => setWithdrawing(false)}
          onDone={async (notice) => {
            setWithdrawing(false);
            await onChanged?.(notice);
          }}
        />
      )}
    </Card>
  );
}

export function SignedAgreementDialog({
  booking,
  onClose,
  onDone,
}: {
  booking: BookingDetail;
  onClose: () => void;
  onDone: () => void | Promise<void>;
}) {
  const [clientSigner, setClientSigner] = useState(booking.client.name);
  const [aghoraSigner, setAghoraSigner] = useState('');
  const [clientSignedOn, setClientSignedOn] = useState('');
  const [aghoraSignedOn, setAghoraSignedOn] = useState('');
  const [clientConfirmed, setClientConfirmed] = useState(false);
  const [aghoraConfirmed, setAghoraConfirmed] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const today = todayIst();
  const finalDate = clientSignedOn > aghoraSignedOn ? clientSignedOn : aghoraSignedOn;
  const datesValid =
    !!clientSignedOn && !!aghoraSignedOn && clientSignedOn <= today && aghoraSignedOn <= today && finalDate >= booking.bookingDate;
  const ready =
    !!booking.quotationId &&
    !!booking.quotation &&
    datesValid &&
    clientSigner.trim().length > 0 &&
    aghoraSigner.trim().length > 0 &&
    clientConfirmed &&
    aghoraConfirmed &&
    file !== null &&
    !fileError;
  const save = useMutation({
    mutationFn: async () => {
      if (!ready || !file || !booking.quotation || !booking.quotationId)
        throw new ApiError(422, 'SIGNATURE_REQUIRED', 'Check the signatories, dates and signed PDF');
      const form = new FormData();
      const fields = {
        clientSigner: clientSigner.trim(),
        aghoraSigner: aghoraSigner.trim(),
        clientSignedOn,
        aghoraSignedOn,
        clientConfirmed: 'true',
        aghoraConfirmed: 'true',
        quotationId: booking.quotationId,
        quotationVersion: String(booking.quotation.version),
        agreementRevision: String(booking.agreementRevision ?? 0),
        // Pass 11, 2b.6: a works booking has no tier.
        ...(booking.tier ? { tier: booking.tier } : {}),
        taxablePaise: String(booking.agreementValuePaise),
      };
      for (const [name, value] of Object.entries(fields)) form.append(name, value);
      form.append('file', file);
      return api<BookingDetail>(`/api/bookings/${booking.id}/signed-agreement`, { method: 'POST', body: form });
    },
    onSuccess: () => onDone(),
  });
  return (
    <Dialog
      title="Record signed agreement"
      size="md"
      icon={FileSignature}
      description="Upload the copy already signed by the Client and Aghora. Check both signatures and dates against that copy."
      onClose={save.isPending ? () => {} : onClose}
      footer={
        <>
          <Button variant="secondary" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button form="signed-agreement-form" type="submit" disabled={!ready} loading={save.isPending}>
            Record signed agreement
          </Button>
        </>
      }
    >
      <form
        id="signed-agreement-form"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) save.mutate();
        }}
      >
        <ErrorBanner error={save.error} />
        <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          {booking.quotation?.docNo ?? 'Quotation'} v{booking.quotation?.version}
          {(booking.agreementRevision ?? 0) > 0 && ' · Agreement revision ' + booking.agreementRevision}
          {booking.tier && ' · ' + TIER_LABEL[booking.tier]} · {formatINR(booking.agreementValuePaise)} before GST
        </p>
        <fieldset disabled={save.isPending} className="grid gap-4 sm:grid-cols-2">
          <Field label="Client signatory" required>
            <Input
              aria-label="Client signatory"
              value={clientSigner}
              maxLength={120}
              onChange={(e) => {
                setClientSigner(e.target.value);
                setClientConfirmed(false);
              }}
            />
          </Field>
          <Field label="Client signed on" required>
            <Input
              aria-label="Client signed on"
              type="date"
              max={today}
              value={clientSignedOn}
              onChange={(e) => {
                setClientSignedOn(e.target.value);
                setClientConfirmed(false);
              }}
            />
          </Field>
          <Field label="Aghora signatory" required>
            <Input
              aria-label="Aghora signatory"
              value={aghoraSigner}
              maxLength={120}
              onChange={(e) => {
                setAghoraSigner(e.target.value);
                setAghoraConfirmed(false);
              }}
            />
          </Field>
          <Field label="Aghora signed on" required>
            <Input
              aria-label="Aghora signed on"
              type="date"
              max={today}
              value={aghoraSignedOn}
              onChange={(e) => {
                setAghoraSignedOn(e.target.value);
                setAghoraConfirmed(false);
              }}
            />
          </Field>
          {clientSignedOn && aghoraSignedOn && !datesValid && (
            <p role="alert" className="text-sm text-red-700 sm:col-span-2">
              Dates must be on or before today. The last signature cannot precede the booking.
            </p>
          )}
          <Field label="Signed agreement PDF" required error={fileError} hint="One PDF, up to 15 MB." className="sm:col-span-2">
            <Input
              aria-label="Signed agreement PDF"
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => {
                const selected = e.target.files?.[0] ?? null;
                setFile(selected);
                setClientConfirmed(false);
                setAghoraConfirmed(false);
                setFileError(
                  selected && selected.size > MAX_SIGNED_BYTES
                    ? 'Choose a PDF up to 15 MB.'
                    : selected && selected.type !== 'application/pdf' && !selected.name.toLowerCase().endsWith('.pdf')
                      ? 'Choose the signed PDF.'
                      : '',
                );
              }}
            />
          </Field>
          <div className="space-y-1 sm:col-span-2">
            <Checkbox
              label="I checked the Client’s signature on this copy"
              checked={clientConfirmed}
              onChange={(e) => setClientConfirmed(e.target.checked)}
            />
            <Checkbox
              label="I checked Aghora’s signature on this copy"
              checked={aghoraConfirmed}
              onChange={(e) => setAghoraConfirmed(e.target.checked)}
            />
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}
