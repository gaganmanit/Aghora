import { can, formatINR, voucherAmountPaise, RECOVERY, CONFLICT_MESSAGES } from '@aghora/shared';
import { focusManager, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { accountLabel } from '../../masterData';
import type { Account, Party, Project } from '../masters/types';
import { Button, Callout } from '../../components/ui';
import type { VoucherPayload } from './lines';
import { voucherKey, type VoucherDetail } from './types';

const hardFailure = (e: unknown) => e instanceof ApiError && ([401, 403, 404].includes(e.status) || e.code === 'VOUCHER_OPERATOR_CHANGED');
const revision = (v: VoucherDetail) => JSON.stringify([v.id, v.updatedAt, v.status]);
const financial = (v: Pick<VoucherDetail, 'projectId' | 'lines'> | VoucherPayload) =>
  JSON.stringify([
    v.projectId,
    v.lines.map((l) => [l.accountId, l.partyId || null, l.projectId || null, l.debitPaise || 0, l.creditPaise || 0, l.narration || null]),
  ]);
interface EditContext {
  blocked: boolean;
  hidden: boolean;
  beforeSave: () => Promise<Record<string, string>>;
  failed: (e: unknown) => void;
  capture: (p: VoucherPayload) => void;
}
const Context = createContext<EditContext | null>(null);
export const useVoucherEdit = () => useContext(Context);

/** Keeps the opening draft intact until the operator deliberately reviews a newer saved copy. */
export function VoucherEdit({
  voucher,
  currentVoucher = voucher,
  readError,
  reading = false,
  children,
  onChecked,
  onConceal,
}: {
  voucher: VoucherDetail;
  currentVoucher?: VoucherDetail;
  readError?: unknown;
  reading?: boolean;
  onChecked?: () => void;
  onConceal?: () => void;
  children: (base: VoucherDetail, generation: number) => ReactNode;
}) {
  const qc = useQueryClient(),
    me = useMe().data;
  const actor = useRef<SessionUser | null>(me ?? null);
  if (!actor.current && me) actor.current = me;
  const [base, setBase] = useState(voucher),
    [generation, setGeneration] = useState(0);
  const [checked, setChecked] = useState(voucher);
  const latest = currentVoucher.updatedAt >= checked.updatedAt ? currentVoucher : checked;
  const [hidden, setHidden] = useState(false),
    [interrupted, setInterrupted] = useState(false),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null),
    [review, setReview] = useState<VoucherDetail | null>(null);
  const [keep, setKeep] = useState({ narration: false, date: false, financial: false });
  const local = useRef<VoucherPayload | null>(null),
    work = useRef(false);
  const actorChanged = !!me && !!actor.current && (me.id !== actor.current.id || me.role !== actor.current.role || !me.active);
  useEffect(() => {
    if (hardFailure(readError) || actorChanged) setHidden(true);
  }, [readError, actorChanged]);
  const privateNow = hidden || actorChanged || hardFailure(readError);
  const stale = revision(base) !== revision(latest) || interrupted;
  const showingReview = review && revision(review) === revision(latest) && !readError;
  const blocked = !!review || privateNow || !!readError || reading || stale || busy || base.status !== 'draft' || !actor.current;
  async function checkIdentity() {
    const token = getTokens()?.accessToken,
      stamp = qc.getQueryState(ME_KEY)?.dataUpdateCount;
    const fresh = await api<SessionUser>('/api/me'),
      cached = qc.getQueryData<SessionUser>(ME_KEY),
      opening = actor.current;
    if (
      !opening ||
      !fresh.active ||
      fresh.id !== opening.id ||
      fresh.role !== opening.role ||
      !can(fresh.role, 'vouchers.create') ||
      getTokens()?.accessToken !== token ||
      (stamp !== qc.getQueryState(ME_KEY)?.dataUpdateCount &&
        (cached?.id !== fresh.id || cached?.role !== fresh.role || cached?.active !== fresh.active))
    ) {
      throw new ApiError(409, 'VOUCHER_OPERATOR_CHANGED', CONFLICT_MESSAGES.VOUCHER_OPERATOR_CHANGED);
    }
    return token;
  }
  function failed(e: unknown) {
    setError(e);
    setInterrupted(true);
    if (hardFailure(e)) {
      setHidden(true);
      onConceal?.();
    }
  }
  async function inspect(adopt = false) {
    if (work.current) return;
    work.current = true;
    setBusy(true);
    setError(null);
    try {
      const token = await checkIdentity();
      await Promise.all(
        [['accounts'], ['parties', 'all'], ['projects']].map((queryKey) => qc.refetchQueries({ queryKey }, { throwOnError: true })),
      );
      const saved = await api<VoucherDetail>(`/api/vouchers/${base.id}`);
      const current = qc.getQueryData<SessionUser>(ME_KEY);
      if (
        saved.id !== base.id ||
        saved.type !== base.type ||
        saved.createdBy !== actor.current?.id ||
        getTokens()?.accessToken !== token ||
        current?.id !== actor.current?.id ||
        current?.role !== actor.current?.role ||
        !current?.active
      )
        throw new ApiError(403, 'VOUCHER_OPERATOR_CHANGED', RECOVERY.notChecked('voucher'));
      qc.setQueryData(voucherKey(base.id), saved);
      setChecked(saved);
      setHidden(false);
      onChecked?.();
      if (adopt && review && revision(saved) === revision(review) && saved.status === 'draft') {
        const draft = local.current;
        const next = {
          ...saved,
          ...(keep.narration && draft ? { narration: draft.narration } : {}),
          ...(keep.date && draft ? { date: draft.date } : {}),
          ...(keep.financial && draft
            ? {
                projectId: draft.projectId,
                amountPaise: voucherAmountPaise(draft.lines),
                lines: draft.lines.map((l) => ({
                  accountId: l.accountId,
                  partyId: l.partyId ?? null,
                  projectId: l.projectId ?? null,
                  debitPaise: l.debitPaise ?? 0,
                  creditPaise: l.creditPaise ?? 0,
                  narration: l.narration ?? null,
                })),
              }
            : {}),
        };
        setBase(next);
        setGeneration((old) => old + 1);
        setInterrupted(false);
        setReview(null);
      } else {
        setReview(saved);
        setKeep({ narration: false, date: false, financial: false });
      }
    } catch (e) {
      failed(e);
    } finally {
      work.current = false;
      setBusy(false);
    }
  }
  useEffect(
    () =>
      focusManager.subscribe((focused) => {
        if (!focused || work.current) return;
        work.current = true;
        setBusy(true);
        void (async () => {
          try {
            const token = await checkIdentity();
            const saved = await api<VoucherDetail>(`/api/vouchers/${voucher.id}`);
            const current = qc.getQueryData<SessionUser>(ME_KEY);
            if (
              saved.id !== voucher.id ||
              saved.createdBy !== actor.current?.id ||
              getTokens()?.accessToken !== token ||
              current?.id !== actor.current?.id ||
              current?.role !== actor.current?.role ||
              !current?.active
            )
              throw new ApiError(403, 'VOUCHER_OPERATOR_CHANGED', RECOVERY.notChecked('voucher'));
            setChecked(saved);
            qc.setQueryData(voucherKey(voucher.id), saved);
          } catch (e) {
            failed(e);
          } finally {
            work.current = false;
            setBusy(false);
          }
        })();
      }),
    [voucher.id, qc],
  );
  const context: EditContext = {
    blocked,
    hidden: privateNow,
    capture: (p) => {
      local.current = p;
    },
    failed,
    beforeSave: async () => {
      if (blocked) throw new ApiError(409, 'VOUCHER_CHANGED', CONFLICT_MESSAGES.VOUCHER_CHANGED);
      try {
        await checkIdentity();
        return { 'if-match': JSON.stringify(base.updatedAt), 'x-expected-operator-id': actor.current!.id };
      } catch (e) {
        failed(e);
        throw e;
      }
    },
  };
  const checkShown = (!showingReview || review?.status !== 'draft') && (stale || !!review || !!readError || base.status !== 'draft');
  const shownError = error ?? readError;
  const changedError = shownError instanceof ApiError && shownError.code === 'VOUCHER_CHANGED' ? shownError : null;
  return (
    <Context.Provider value={context}>
      {privateNow ? (
        <Callout
          title="Voucher access needs checking"
          action={
            <Button loading={busy} onClick={() => void inspect()}>
              Check saved voucher
            </Button>
          }
        >
          {RECOVERY.keptHere}
          <ErrorBanner error={error} />
        </Callout>
      ) : (
        <>
          {/* A "changed" refusal is said once, inside the check callout. */}
          <ErrorBanner error={error ?? readError} shownBelow={checkShown ? ['VOUCHER_CHANGED'] : undefined} />
          {checkShown && (
            <Callout
              title="Check the saved voucher"
              action={
                <Button loading={busy} onClick={() => void inspect()}>
                  Check saved voucher
                </Button>
              }
            >
              {changedError ? (
                <p className="recovery">{changedError.message}</p>
              ) : (
                'Your entries are kept. Review the current supplier, accounts and amounts before continuing.'
              )}
            </Callout>
          )}
          {showingReview && review && (
            <section
              aria-label="Compare saved voucher"
              className="mb-5 min-w-0 space-y-3 rounded-lg border p-3 whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              <h3 className="font-semibold">Saved voucher · {review.status}</h3>
              <p>Saved narration: {review.narration}</p>
              <p>Saved date: {review.date}</p>
              <p>Saved amount: {formatINR(review.amountPaise)}</p>
              <p>
                Saved project:{' '}
                {review.projectId
                  ? (qc.getQueryData<Project[]>(['projects'])?.find((p) => p.id === review.projectId)?.name ?? review.projectId)
                  : 'None'}
              </p>
              <ul aria-label="Saved ledger lines" className="space-y-2 border-y border-slate-200 py-3">
                {review.lines.map((line, index) => {
                  const account = qc.getQueryData<Account[]>(['accounts'])?.find((a) => a.id === line.accountId),
                    party = qc.getQueryData<Party[]>(['parties', 'all'])?.find((p) => p.id === line.partyId);
                  return (
                    <li key={index}>
                      {account ? accountLabel(account) : line.accountId}
                      {party ? ' · ' + party.name : ''}
                      {line.projectId
                        ? ' · Project: ' +
                          (qc.getQueryData<Project[]>(['projects'])?.find((p) => p.id === line.projectId)?.name ?? line.projectId)
                        : ''}
                      {line.narration ? ' · ' + line.narration : ''} · Debit {formatINR(line.debitPaise)} · Credit{' '}
                      {formatINR(line.creditPaise)}
                    </li>
                  );
                })}
              </ul>
              {review.status === 'draft' && (
                <>
                  <p>Unchecked fields use the saved values.</p>
                  <label className="block">
                    <input
                      type="checkbox"
                      checked={keep.narration}
                      onChange={(e) => setKeep((old) => ({ ...old, narration: e.target.checked }))}
                    />{' '}
                    Keep my unsent narration
                  </label>
                  <label className="block">
                    <input type="checkbox" checked={keep.date} onChange={(e) => setKeep((old) => ({ ...old, date: e.target.checked }))} />{' '}
                    Keep my date
                  </label>
                  {local.current && financial(local.current) !== financial(base) && (
                    <label className="block">
                      <input
                        type="checkbox"
                        checked={keep.financial}
                        onChange={(e) => setKeep((old) => ({ ...old, financial: e.target.checked }))}
                      />{' '}
                      Keep my supplier, accounts and amounts
                    </label>
                  )}
                  <Button loading={busy} onClick={() => void inspect(true)}>
                    Continue with reviewed changes
                  </Button>
                </>
              )}
            </section>
          )}
        </>
      )}
      {children(base, generation)}
    </Context.Provider>
  );
}
