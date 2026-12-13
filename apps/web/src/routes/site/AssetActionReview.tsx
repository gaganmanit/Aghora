import { ASSET_CONDITION_LABEL, can } from '@aghora/shared';
import { focusManager, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout } from '../../components/ui';
import { docKey, type AssetDetail } from './types';
const privateFailure = (e: unknown) => e instanceof ApiError && ([401, 403, 404].includes(e.status) || e.code === 'ASSET_OPERATOR_CHANGED');
const stamp = (a: AssetDetail) =>
  JSON.stringify([
    a.id,
    a.updatedAt,
    a.projectId,
    a.transferId,
    a.custodianType,
    a.custodianUserId,
    a.custodianContractorId,
    a.condition,
    a.qty,
  ]);
export interface AssetActionPrivacy {
  hidden?: boolean;
  onConceal?: () => void;
  onReviewed?: () => void;
}
/** A retained immediate instruction must be reviewed against the asset state that it will change. */
export function useAssetActionReview(a: AssetDetail, kind: 'transfer' | 'custody' | 'condition', privacy: AssetActionPrivacy) {
  const qc = useQueryClient(),
    me = useMe().data!;
  const [operator] = useState(me),
    [opened, setOpened] = useState(a),
    [review, setReview] = useState<AssetDetail | null>(null);
  const [paused, setPaused] = useState(false),
    [interrupted, setInterrupted] = useState(false),
    [checking, setChecking] = useState(false),
    [error, setError] = useState<unknown>(null);
  const latest = useRef(a);
  latest.current = a;
  const busy = useRef(false);
  const changedActor = me.id !== operator.id || me.role !== operator.role || !me.active;
  const hidden = !!privacy.hidden || paused || changedActor;
  const stale = stamp(a) !== stamp(opened) || !opened.updatedAt || interrupted;
  useEffect(() => {
    if (changedActor) {
      setPaused(true);
      privacy.onConceal?.();
    }
  }, [changedActor]);
  async function identity() {
    const token = getTokens()?.accessToken,
      generation = qc.getQueryState(ME_KEY)?.dataUpdateCount;
    const fresh = await api<SessionUser>('/api/me'),
      cached = qc.getQueryData<SessionUser>(ME_KEY);
    if (
      fresh.id !== operator.id ||
      fresh.role !== operator.role ||
      !fresh.active ||
      getTokens()?.accessToken !== token ||
      (generation !== qc.getQueryState(ME_KEY)?.dataUpdateCount &&
        (cached?.id !== fresh.id || cached?.role !== fresh.role || cached?.active !== fresh.active))
    )
      throw new ApiError(409, 'ASSET_OPERATOR_CHANGED', 'Return to the original authorised account and check the asset.');
    return token;
  }
  function failed(e: unknown) {
    setError(e);
    setInterrupted(true);
    setReview(null);
    if (privateFailure(e)) {
      setPaused(true);
      privacy.onConceal?.();
    }
  }
  async function read() {
    const token = await identity(),
      fresh = await api<AssetDetail>(`/api/assets/${opened.id}`),
      cached = qc.getQueryData<SessionUser>(ME_KEY);
    if (
      fresh.id !== opened.id ||
      !fresh.updatedAt ||
      getTokens()?.accessToken !== token ||
      cached?.id !== operator.id ||
      cached?.role !== operator.role ||
      !cached?.active
    )
      throw new ApiError(403, 'ASSET_OPERATOR_CHANGED', 'The current asset could not be confirmed.');
    const permitted =
      kind === 'transfer'
        ? can(operator.role, 'assets.manage')
        : can(operator.role, 'assets.manage') ||
          (can(operator.role, 'assets.verify') && (operator.role !== 'supervisor' || operator.projectIds.includes(fresh.projectId)));
    if (!permitted) throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to change this asset.');
    return fresh;
  }
  async function check(adopt = false) {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    setError(null);
    try {
      const fresh = await read();
      qc.setQueryData(docKey('asset', opened.id), fresh);
      setPaused(false);
      privacy.onReviewed?.();
      if (adopt && review && stamp(fresh) === stamp(review)) {
        setOpened(fresh);
        setInterrupted(false);
        setReview(null);
      } else setReview(fresh);
    } catch (e) {
      failed(e);
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }
  useEffect(
    () =>
      focusManager.subscribe((focused) => {
        if (!focused || busy.current) return;
        busy.current = true;
        setChecking(true);
        void read()
          .then((fresh) => {
            qc.setQueryData(docKey('asset', opened.id), fresh);
          })
          .catch(failed)
          .finally(() => {
            busy.current = false;
            setChecking(false);
          });
      }),
    [opened.id],
  );
  const blocked = hidden || stale || checking || opened.condition === 'written_off';
  const before = async () => {
    if (blocked) throw new ApiError(409, 'ASSET_CHANGED', 'Check the current asset before continuing.');
    await identity();
    if (stamp(latest.current) !== stamp(opened)) throw new ApiError(409, 'ASSET_CHANGED', 'This asset changed. Check its current state.');
    return { 'if-match': JSON.stringify(opened.updatedAt), 'x-expected-operator-id': operator.id };
  };
  const feedback = (
    <>
      <ErrorBanner error={error} />
      {(hidden || stale) && (
        <Callout
          title={hidden ? 'Asset access needs checking' : 'Asset state changed'}
          action={
            <Button loading={checking} onClick={() => void check()}>
              Check current asset
            </Button>
          }
        >
          Your instruction is kept. Check the current site, holder and condition before continuing.
        </Callout>
      )}
      {!hidden && review && (
        <section aria-label="Current asset state" className="space-y-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
          <p>
            Site: {review.projectCode} {review.projectName}
          </p>
          <p>Holder: {review.custodianName}</p>
          <p>Condition: {ASSET_CONDITION_LABEL[review.condition]}</p>
          <p>Pieces: {review.qty}</p>
          {review.condition !== 'written_off' && (
            <Button loading={checking} onClick={() => void check(true)}>
              Review this state
            </Button>
          )}
        </section>
      )}
    </>
  );
  return { opened, hidden, blocked, checking, feedback, before, failed, busy };
}
