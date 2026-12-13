import { can } from '@aghora/shared';
import { focusManager, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { useMe } from '../../auth';
import { BANK_KEY, type BankAccount, type StatementLine } from './types';

export interface BankPin { operatorId: string; accountId: string; line: StatementLine }
export const lineKey = (accountId: string, actorId: string | undefined) => [...BANK_KEY, 'lines', accountId, actorId];
export const bankExpected = (pin: BankPin) => ({ operatorId: pin.operatorId, accountId: pin.accountId,
  status: pin.line.status, voucherId: pin.line.voucherId, journalLineId: pin.line.journalLineId });
export const cancelledLink = (line: StatementLine) => line.status === 'voucher_pending' && !!line.voucherId && line.voucherStatus === 'cancelled' && !line.journalLineId;
const changed = () => new ApiError(409, 'BANK_LINK_CHANGED', 'The statement link changed. Check the current voucher and match before continuing.');
const contextChanged = () => new ApiError(409, 'BANK_OPERATOR_CHANGED', 'The signed-in account or permissions changed. Check the statement with the original account.');
export const bankActorState = (actor: SessionUser | undefined) => JSON.stringify(actor ? { id: actor.id, role: actor.role, projectIds: actor.projectIds } : null);
interface BankReadObserver { assertCurrent: () => void; onActor: (actor: SessionUser) => void; onAccounts: (accounts: BankAccount[]) => void }
/** An older reply cannot overwrite a newer cached identity/permission decision. */
export function bankReadObserver(qc: QueryClient, operatorId: string | undefined, epoch?: { current: number }): BankReadObserver {
  let authority = bankActorState(qc.getQueryData<SessionUser>(['me']));
  const started = epoch?.current;
  const assertCurrent = () => {
    if (epoch?.current !== started || authority !== bankActorState(qc.getQueryData<SessionUser>(['me']))) throw contextChanged();
  };
  return {
    assertCurrent,
    onActor: actor => { assertCurrent(); if (actor.id !== operatorId) throw contextChanged(); authority = bankActorState(actor); qc.setQueryData(['me'], actor); },
    onAccounts: accounts => { assertCurrent(); qc.setQueryData([...BANK_KEY, 'accounts', operatorId], accounts); },
  };
}
/** In-flight reads started before focus are cancelled and cannot publish old authority. */
export function useBankFocusGuard(key: readonly unknown[], refetch: () => Promise<unknown>, epoch: { current: number }) {
  const qc = useQueryClient(), [checking, setChecking] = useState(false), identity = JSON.stringify(key);
  useEffect(() => {
    let active = true;
    const unsubscribe = focusManager.subscribe(focused => {
      if (!focused) return;
      const turn = ++epoch.current; setChecking(true);
      void qc.cancelQueries({ queryKey: key, exact: true }).then(() => active ? refetch() : undefined).catch(() => {}).finally(() => {
        if (active && epoch.current === turn) setChecking(false);
      });
    });
    return () => { active = false; epoch.current++; unsubscribe(); };
  }, [qc, identity, refetch, epoch]);
  return checking;
}
export async function readBankLines(accountId: string, operatorId: string | undefined, writer = false, observer?: BankReadObserver) {
  observer?.assertCurrent();
  const actor = await api<SessionUser>('/api/me');
  observer?.assertCurrent();
  if (!operatorId || actor.id !== operatorId) throw new ApiError(409, 'BANK_OPERATOR_CHANGED', 'The signed-in account changed. Reopen the statement with the original account.');
  observer?.onActor(actor);
  if (!can(actor.role, writer ? 'bank.reconcile' : 'reports.view')) throw new ApiError(403, 'FORBIDDEN', 'Bank reconciliation is unavailable for this account.');
  const accounts = await api<BankAccount[]>('/api/bank/accounts'); observer?.assertCurrent();
  if (!accounts.some(account => account.id === accountId)) throw new ApiError(404, 'BANK_ACCOUNT_UNAVAILABLE', 'The original bank account is unavailable.');
  observer?.onAccounts(accounts);
  const rows = await api<StatementLine[]>(`/api/bank/lines?accountId=${encodeURIComponent(accountId)}`); observer?.assertCurrent();
  return rows;
}
export async function readBankLine(pin: BankPin, release = false, observer?: BankReadObserver) {
  const rows = await readBankLines(pin.accountId, pin.operatorId, true, observer);
  const line = rows.find(row => row.id === pin.line.id);
  if (!line) throw new ApiError(404, 'BANK_LINE_NOT_FOUND', 'The statement line is unavailable.');
  if (line.statementId !== pin.line.statementId) throw changed();
  if (release && line.status === 'unmatched' && !line.voucherId && !line.journalLineId) return { rows, line, released: true };
  if (line.status !== pin.line.status || line.voucherId !== pin.line.voucherId || line.journalLineId !== pin.line.journalLineId || release && !cancelledLink(line)) throw changed();
  return { rows, line, released: false };
}
export function useBankLineCheck(pin: BankPin, release = false) {
  const qc = useQueryClient(), actor = useMe().data, epoch = useRef(0);
  const mounted = useRef(true); useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++; }; }, []);
  const actorRef = useRef(actor); actorRef.current = actor;
  const [paused, setPaused] = useState(false);
  const allowed = actor?.id === pin.operatorId && can(actor.role, 'bank.reconcile');
  useEffect(() => { if (!allowed) setPaused(true); }, [allowed]);
  const key = [...BANK_KEY, 'line-check', pin.accountId, pin.line.id, pin.operatorId, bankExpected(pin), release];
  const query = useQuery({
    queryKey: key, retry: false, refetchOnWindowFocus: false, refetchOnMount: 'always',
    queryFn: async () => {
      const observed = bankReadObserver(qc, pin.operatorId, epoch);
      const result = await readBankLine(pin, release, observed); observed.assertCurrent();
      if (actorRef.current?.id !== pin.operatorId || !can(actorRef.current.role, 'bank.reconcile')) throw contextChanged();
      qc.setQueryData(lineKey(pin.accountId, pin.operatorId), result.rows);
      setPaused(false); return { ...result, actorState: bankActorState(qc.getQueryData<SessionUser>(['me'])) };
    },
  });
  const focusChecking = useBankFocusGuard(key, query.refetch, epoch);
  const blocked = paused || !allowed || focusChecking || query.isFetching || query.isError || !query.data;
  const check = async () => {
    const result = await query.refetch();
    if (result.error) throw result.error;
    if (!mounted.current || !result.data || result.data.actorState !== bankActorState(qc.getQueryData<SessionUser>(['me'])) || actorRef.current?.id !== pin.operatorId || !can(actorRef.current.role, 'bank.reconcile')) throw contextChanged();
    return result.data;
  };
  return { query, blocked, check, pause: () => setPaused(true), line: blocked ? undefined : query.data?.line, released: !blocked && query.data?.released };
}
