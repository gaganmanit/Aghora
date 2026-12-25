import {
  can,
  CONTRACT_MODEL_LABEL,
  CONTRACT_MODELS,
  formatINR,
  MEASURE_TYPE_LABEL,
  qtyToMilli,
  qtyValuePaise,
  TDS_SECTION_LABEL,
  TDS_SECTIONS,
  tdsSectionLabel,
  type ContractModel,
  type TdsSection, RECOVERY, CONFLICT_MESSAGES } from '@aghora/shared';
import { focusManager, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Flag, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { PercentInput } from '../../components/PercentInput';
import {
  Button,
  Callout,
  Card,
  Checkbox,
  Field,
  IconButton,
  Input,
  LoadingState,
  SegmentedTabs,
  Select,
  StickyBar,
  Textarea,
  TotalsPanel,
} from '../../components/ui';
import { bpsLabel, docSettings, projectLabel, useProjects, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import type { Project } from '../masters/types';
import { cleanQty } from '../purchase/parts';
import { useContractors, useRateCards } from './parts';
import { MakeRateCardButton } from './RateCardDrawer';
import { CONTRACT_KEYS, CONTRACTORS_PATH, woKey, type ContractorRow, type RateCard, type WoDetail } from './types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
const validQty = (q: string) => QTY_RE.test(q.trim()) && Number(q) > 0;

interface ItemValues {
  key: number;
  rateItemId: string;
  description: string;
  qty: string;
  ratePaise: number | null;
}
interface MilestoneValues {
  key: number;
  name: string;
  dueDate: string;
  shareBps: number | null;
}
let nextKey = 1;
const blankItem = (): ItemValues => ({
  key: nextKey++,
  rateItemId: '',
  description: '',
  qty: '',
  ratePaise: null,
});
const blankMilestone = (): MilestoneValues => ({
  key: nextKey++,
  name: '',
  dueDate: '',
  shareBps: null,
});

const DEFAULT_TERMS =
  'Work to be measured jointly in the measurement book. Running bills fortnightly against verified measurements. Retention released after the defects liability period. Material issued by us; wastage beyond the agreed norm is recovered at issue rate.';

type FormValues = {
  projectId: string;
  rateCardId: string;
  model: ContractModel;
  title: string;
  scope: string;
  woDate: string;
  startDate: string;
  endDate: string;
  retention: number | null;
  tds: TdsSection | '' | 'none';
  advance: number | null;
  recovery: number | null;
  terms: string;
  items: Array<Omit<ItemValues, 'key'>>;
  milestones: Array<Omit<MilestoneValues, 'key'>>;
};
type ValueKey = keyof FormValues;
const VALUE_LABELS: Record<ValueKey, string> = {
  projectId: 'Site',
  rateCardId: 'Rate card',
  model: 'Contract model',
  title: 'Title',
  scope: 'Scope of work',
  woDate: 'Order date',
  startDate: 'Start',
  endDate: 'Finish by',
  retention: 'Retention',
  tds: 'TDS',
  advance: 'Advance',
  recovery: 'Advance recovery',
  terms: 'Terms',
  items: 'Scope lines',
  milestones: 'Milestones',
};
const revisionValid = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const identityState = (actor?: SessionUser) => JSON.stringify(actor ? [actor.id, actor.role, actor.active, actor.projectIds] : null);
const operatorChanged = () =>
  new ApiError(409, 'WO_OPERATOR_CHANGED', RECOVERY.otherLogin('form'));
const hardFailure = (cause: unknown) =>
  cause instanceof ApiError && ([401, 403, 404].includes(cause.status) || cause.code === 'WO_OPERATOR_CHANGED');
const fromOrder = (wo: WoDetail): FormValues => ({
  projectId: wo.projectId,
  rateCardId: wo.rateCardId,
  model: wo.contractModel,
  title: wo.title,
  scope: wo.scope ?? '',
  woDate: wo.woDate,
  startDate: wo.startDate ?? '',
  endDate: wo.endDate ?? '',
  retention: wo.retentionBps ?? 500,
  tds: wo.tdsSection ?? 'none',
  advance: wo.advancePaise ?? 0,
  recovery: wo.advanceRecoveryBps ?? 0,
  terms: wo.terms ?? '',
  items: wo.items.map((item) => ({
    rateItemId: item.rateItemId,
    description: item.description,
    qty: cleanQty(Number(item.qty)),
    ratePaise: item.ratePaise ?? null,
  })),
  milestones: wo.milestones.map((item) => ({ name: item.name, dueDate: item.dueDate ?? '', shareBps: item.shareBps })),
});
const valueSignature = (key: ValueKey, value: FormValues[ValueKey]) => {
  if (key === 'items')
    return JSON.stringify(
      (value as FormValues['items']).map((item) => ({
        rateItemId: item.rateItemId,
        description: item.description.trim(),
        qty: validQty(item.qty) ? qtyToMilli(item.qty.trim()).toString() : item.qty.trim(),
        ratePaise: item.ratePaise,
      })),
    );
  if (key === 'milestones') return JSON.stringify((value as FormValues['milestones']).map((item) => ({ ...item, name: item.name.trim() })));
  return JSON.stringify(typeof value === 'string' ? value.trim() : value);
};
const sameValues = (a: FormValues, b: FormValues) =>
  Object.keys(VALUE_LABELS).every(
    (key) => valueSignature(key as ValueKey, a[key as ValueKey]) === valueSignature(key as ValueKey, b[key as ValueKey]),
  );

/**
 * Work order entry: contractor (with a contract profile), site, the rate card the scope
 * comes from, model, dates, retention, advance and TDS; scope lines priced from the card
 * (a different rate is an override the owner must accept); milestones. Saves a draft.
 */
export function WoForm({
  wo,
  currentWo,
  readError,
  contractorId,
  onSaved,
  onCancel,
}: {
  wo?: WoDetail;
  currentWo?: WoDetail;
  readError?: unknown;
  contractorId?: string;
  onSaved: (w: WoDetail) => void;
  onCancel?: () => void;
}) {
  const contractors = useContractors(),
    cards = useRateCards(),
    projects = useProjects(),
    settings = useSettings(),
    identity = useMe();
  const [openingWo] = useState(() => (wo ? structuredClone(wo) : undefined)),
    openingActor = useRef<SessionUser | undefined>(undefined);
  if (!openingActor.current && identity.data) openingActor.current = identity.data;
  const failures = [contractors.error, cards.error, projects.error, settings.error];
  const error = failures.find(hardFailure) ?? failures.find(Boolean);
  const retained = useRef<
    { contractors: ContractorRow[]; cards: RateCard[]; projects: Project[]; tdsRates: Partial<Record<TdsSection, number>> } | undefined
  >(undefined);
  if (contractors.data && cards.data && projects.data && settings.data && !error)
    retained.current = {
      contractors: contractors.data,
      cards: cards.data,
      projects: projects.data,
      tdsRates: docSettings(settings.data).tdsSections,
    };
  if (!retained.current || !openingActor.current) return error ? <ErrorBanner error={error} /> : <LoadingState />;
  const refreshContext = async () => {
    const reads = await Promise.all([contractors.refetch(), cards.refetch(), projects.refetch(), settings.refetch()]);
    const failure = reads.find((read) => hardFailure(read.error)) ?? reads.find((read) => read.error);
    if (failure) throw failure.error;
  };
  return (
    <Inner
      wo={openingWo}
      incomingWo={currentWo ?? wo}
      initialContractor={contractorId}
      {...retained.current}
      openingActorId={openingActor.current.id}
      identity={identity.data}
      identityError={identity.error}
      contextError={hardFailure(readError) ? readError : (error ?? readError)}
      contextFetching={contractors.isFetching || cards.isFetching || projects.isFetching || settings.isFetching}
      refreshContext={refreshContext}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  );
}

function Inner({
  wo,
  initialContractor,
  incomingWo,
  openingActorId,
  identity,
  identityError,
  contextError,
  contextFetching,
  refreshContext,
  contractors,
  cards,
  projects,
  tdsRates,
  onSaved,
  onCancel,
}: {
  wo?: WoDetail;
  incomingWo?: WoDetail;
  openingActorId: string;
  identity?: SessionUser;
  identityError: unknown;
  contextError: unknown;
  contextFetching: boolean;
  refreshContext: () => Promise<void>;
  initialContractor?: string;
  contractors: ContractorRow[];
  cards: RateCard[];
  projects: Project[];
  tdsRates: Partial<Record<TdsSection, number>>;
  onSaved: (w: WoDetail) => void;
  onCancel?: () => void;
}) {
  const qc = useQueryClient();
  const eligible = contractors.filter((c) => (c.active && c.model) || c.id === wo?.contractorId);
  const [contractorId, setContractorId] = useState(
    wo?.contractorId ?? (initialContractor && eligible.some((c) => c.id === initialContractor) ? initialContractor : ''),
  );
  const contractor = contractors.find((c) => c.id === contractorId);
  const contractorCards = cards.filter((c) => c.contractorId === contractorId && (c.active || c.id === wo?.rateCardId));
  const [rateCardId, setRateCardId] = useState(wo?.rateCardId ?? contractorCards[0]?.id ?? '');
  const card = cards.find((c) => c.id === rateCardId);
  const [projectId, setProjectId] = useState(wo?.projectId ?? '');
  const [model, setModel] = useState<ContractModel>(
    wo?.contractModel ?? (contractor?.model === 'labour_only' ? 'labour_only' : 'sqft_rate'),
  );
  const [title, setTitle] = useState(wo?.title ?? '');
  const [scope, setScope] = useState(wo?.scope ?? '');
  const [woDate, setWoDate] = useState(wo?.woDate ?? todayIst());
  const [startDate, setStartDate] = useState(wo?.startDate ?? '');
  const [endDate, setEndDate] = useState(wo?.endDate ?? '');
  const [retention, setRetention] = useState<number | null>(wo?.retentionBps ?? contractor?.defaultRetentionBps ?? 500);
  const [tds, setTds] = useState<TdsSection | '' | 'none'>(wo ? (wo.tdsSection ?? 'none') : '');
  const [advance, setAdvance] = useState<number | null>(wo?.advancePaise ?? 0);
  const [recovery, setRecovery] = useState<number | null>(wo?.advanceRecoveryBps ?? 0);
  const [terms, setTerms] = useState(wo?.terms ?? DEFAULT_TERMS);
  const [items, setItems] = useState<ItemValues[]>(() =>
    wo
      ? wo.items.map((i) => ({
          key: nextKey++,
          rateItemId: i.rateItemId,
          description: i.description,
          qty: cleanQty(Number(i.qty)),
          ratePaise: i.ratePaise ?? null,
        }))
      : [blankItem()],
  );
  const [milestones, setMilestones] = useState<MilestoneValues[]>(() =>
    wo
      ? wo.milestones.map((m) => ({
          key: nextKey++,
          name: m.name,
          dueDate: m.dueDate ?? '',
          shareBps: m.shareBps,
        }))
      : [],
  );
  const [tried, setTried] = useState(false);
  const [basis, setBasis] = useState(wo),
    [baseValues, setBaseValues] = useState(() => (wo ? fromOrder(wo) : undefined));
  const [needsCheck, setNeedsCheck] = useState(!!wo && !revisionValid(wo.updatedAt)),
    [privateDraft, setPrivate] = useState(false),
    [review, setReview] = useState<WoDetail>(),
    [keep, setKeep] = useState<Set<ValueKey>>(new Set());
  const [checking, setChecking] = useState(false),
    [focusChecking, setFocusChecking] = useState(false),
    [recoveryError, setRecoveryError] = useState<unknown>(),
    [createUnconfirmed, setCreateUnconfirmed] = useState(false),
    [incomingChanged, setIncomingChanged] = useState(false);
  const busy = useRef(false),
    mounted = useRef(true),
    epoch = useRef(0),
    knownCreate = useRef<string | undefined>(undefined),
    stage = useRef<'preflight' | 'patch' | 'create'>('preflight');
  const authority = identityState(identity),
    lastAuthority = useRef(authority);
  if (lastAuthority.current !== authority) {
    lastAuthority.current = authority;
    epoch.current++;
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current++;
    };
  }, []);
  const actorEligible = (actor?: SessionUser) =>
    !!actor?.active && actor.id === openingActorId && can(actor.role, 'contracts.manage') && (!wo || wo.createdBy === openingActorId);
  const incomingSignature = JSON.stringify(incomingWo ? [incomingWo.id, incomingWo.updatedAt, incomingWo.status] : null),
    seenIncoming = useRef(incomingSignature);
  useEffect(() => {
    if (seenIncoming.current !== incomingSignature) {
      seenIncoming.current = incomingSignature;
      if (
        basis &&
        incomingWo &&
        (incomingWo.id !== basis.id || incomingWo.updatedAt !== basis.updatedAt || incomingWo.status !== basis.status)
      )
        setIncomingChanged(true);
    }
  }, [incomingSignature, basis]);
  const wrongScope = !!wo && !!incomingWo && wo.id !== incomingWo.id;
  const contextDenied = hardFailure(contextError) || hardFailure(identityError);
  useEffect(() => {
    setFocusChecking(false);
    if (!actorEligible(identity) || contextDenied || wrongScope) {
      epoch.current++;
      setPrivate(true);
      setNeedsCheck(true);
      setReview(undefined);
    }
  }, [authority, contextDenied, wrongScope]);
  const concealed = privateDraft || !actorEligible(identity) || contextDenied || wrongScope;
  const blocked =
    concealed ||
    focusChecking ||
    needsCheck ||
    !!review ||
    incomingChanged ||
    createUnconfirmed ||
    !!contextError ||
    contextFetching ||
    !!identityError;

  const rateItems = useMemo(() => new Map((card?.items ?? []).map((i) => [i.id, i])), [card]);

  const pickContractor = (id: string) => {
    setContractorId(id);
    const c = contractors.find((x) => x.id === id);
    const first = cards.find((x) => x.contractorId === id && x.active);
    setRateCardId(first?.id ?? '');
    setItems([blankItem()]);
    if (c?.defaultRetentionBps != null) setRetention(c.defaultRetentionBps);
    if (c?.model === 'labour_only') setModel('labour_only');
    if (c?.model === 'sqft_rate') setModel('sqft_rate');
  };
  const setItem = (key: number, patch: Partial<ItemValues>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const setMs = (key: number, patch: Partial<MilestoneValues>) =>
    setMilestones((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const amountOf = (i: ItemValues) =>
    validQty(i.qty) && i.ratePaise && i.ratePaise > 0 ? qtyValuePaise(qtyToMilli(i.qty.trim()), i.ratePaise) : 0;
  const total = items.reduce((s, i) => s + amountOf(i), 0);
  const shareTotal = milestones.reduce((s, m) => s + (m.shareBps ?? 0), 0);
  const modelOk = !contractor?.model || contractor.model === 'both' || contractor.model === model;
  const profileTds = contractor?.tdsSection ?? null;

  const itemErr = (i: ItemValues) => ({
    rateItemId: !i.rateItemId
      ? 'Choose the item'
      : items.filter((x) => x.rateItemId === i.rateItemId).length > 1
        ? 'Already on the order'
        : undefined,
    qty: !validQty(i.qty) ? 'Quantity above zero' : undefined,
    ratePaise: !i.ratePaise || i.ratePaise <= 0 ? 'Enter the rate' : undefined,
  });
  const msErr = (m: MilestoneValues) => ({
    name: !m.name.trim() ? 'Name the milestone' : undefined,
  });
  const headErr = {
    contractorId: !contractorId ? 'Choose the contractor' : undefined,
    projectId: !projectId ? 'Choose the site' : undefined,
    rateCardId: !rateCardId ? 'Choose a rate card' : undefined,
    title: !title.trim() ? 'Give the order a title' : undefined,
    model: !modelOk
      ? `${contractor?.name} is engaged ${contractor?.model === 'labour_only' ? 'for labour only' : 'on item rates'}`
      : undefined,
    endDate: startDate && endDate && endDate < startDate ? 'Before the start date' : undefined,
    retention: retention == null || Number.isNaN(retention) ? 'Enter a percentage' : undefined,
    recovery: (advance ?? 0) > 0 && !recovery ? 'Set the share of each bill that recovers the advance' : undefined,
    shares: shareTotal > 10000 ? 'Milestone shares add up to more than 100%' : undefined,
  };
  const invalid =
    Object.values(headErr).some(Boolean) ||
    items.some((i) => Object.values(itemErr(i)).some(Boolean)) ||
    milestones.some((m) => Object.values(msErr(m)).some(Boolean));
  const overrides = items.filter((i) => {
    const ri = rateItems.get(i.rateItemId);
    return ri && i.ratePaise != null && i.ratePaise !== ri.ratePaise;
  });

  const values = (): FormValues => ({
    projectId,
    rateCardId,
    model,
    title,
    scope,
    woDate,
    startDate,
    endDate,
    retention,
    tds,
    advance,
    recovery,
    terms,
    items: items.map(({ key: _, ...item }) => item),
    milestones: milestones.map(({ key: _, ...milestone }) => milestone),
  });
  const apply = (next: FormValues) => {
    setProjectId(next.projectId);
    setRateCardId(next.rateCardId);
    setModel(next.model);
    setTitle(next.title);
    setScope(next.scope);
    setWoDate(next.woDate);
    setStartDate(next.startDate);
    setEndDate(next.endDate);
    setRetention(next.retention);
    setTds(next.tds);
    setAdvance(next.advance);
    setRecovery(next.recovery);
    setTerms(next.terms);
    setItems(next.items.map((item) => ({ ...item, key: nextKey++ })));
    setMilestones(next.milestones.map((item) => ({ ...item, key: nextKey++ })));
  };
  const expectedValues = (entered: FormValues): FormValues => ({
    ...entered,
    recovery: (entered.advance ?? 0) > 0 ? (entered.recovery ?? 0) : 0,
    tds: entered.tds === '' ? (wo ? (basis?.tdsSection ?? 'none') : (profileTds ?? 'none')) : entered.tds,
    items: entered.items.map((item) => ({
      ...item,
      description: item.description.trim() || rateItems.get(item.rateItemId)?.description || '',
    })),
  });
  const observe = () => {
    const started = epoch.current,
      token = getTokens()?.accessToken;
    let accepted = qc.getQueryState<SessionUser>(ME_KEY);
    const guard = () => {
      const now = qc.getQueryState<SessionUser>(ME_KEY);
      if (
        !mounted.current ||
        epoch.current !== started ||
        token !== getTokens()?.accessToken ||
        now?.data !== accepted?.data ||
        now?.dataUpdateCount !== accepted?.dataUpdateCount
      )
        throw operatorChanged();
    };
    const confirm = async () => {
      guard();
      const actor = await api<SessionUser>('/api/me');
      guard();
      const changed = identityState(actor) !== identityState(accepted?.data);
      qc.setQueryData(ME_KEY, actor);
      accepted = qc.getQueryState<SessionUser>(ME_KEY);
      if (changed || !actorEligible(actor)) throw operatorChanged();
    };
    return { guard, confirm };
  };
  useEffect(
    () =>
      focusManager.subscribe((focused) => {
        if (!focused) return;
        const turn = ++epoch.current;
        setFocusChecking(true);
        const witness = observe();
        void witness
          .confirm()
          .catch((cause) => {
            if (mounted.current && turn === epoch.current) {
              setPrivate(true);
              setNeedsCheck(true);
              setReview(undefined);
              setRecoveryError(cause);
            }
          })
          .finally(() => {
            if (mounted.current && turn === epoch.current) setFocusChecking(false);
          });
      }),
    [authority],
  );
  const verify = (fresh: WoDetail, id?: string) => {
    if (
      !fresh ||
      !revisionValid(fresh.updatedAt) ||
      !/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(fresh.id) ||
      (id && fresh.id !== id) ||
      fresh.createdBy !== openingActorId ||
      fresh.contractorId !== (wo?.contractorId ?? contractorId) ||
      !Array.isArray(fresh.items) ||
      !Array.isArray(fresh.milestones)
    )
      throw new ApiError(502, 'WO_IDENTITY', RECOVERY.notChecked('work order'));
    return fresh;
  };
  const readSaved = async (witness: ReturnType<typeof observe>) => {
    await witness.confirm();
    const id = wo?.id ?? knownCreate.current;
    if (!id) return undefined;
    const fresh = verify(await api<WoDetail>('/api/work-orders/' + id), id);
    witness.guard();
    await witness.confirm();
    return fresh;
  };
  const failed = (cause: unknown) => {
    if (!mounted.current) return;
    setRecoveryError(cause);
    setReview(undefined);
    if (hardFailure(cause)) setPrivate(true);
    if (!(cause instanceof ApiError && [400, 422].includes(cause.status))) setNeedsCheck(true);
  };
  const save = useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: async (entered: FormValues) => {
      const witness = observe();
      stage.current = 'preflight';
      await witness.confirm();
      const body = {
        projectId: entered.projectId,
        rateCardId: entered.rateCardId,
        contractModel: entered.model,
        title: entered.title.trim(),
        scope: entered.scope.trim() || null,
        woDate: entered.woDate,
        startDate: entered.startDate || null,
        endDate: entered.endDate || null,
        retentionBps: entered.retention!,
        advancePaise: entered.advance ?? 0,
        advanceRecoveryBps: (entered.advance ?? 0) > 0 ? (entered.recovery ?? 0) : 0,
        ...(entered.tds === '' ? {} : { tdsSection: entered.tds === 'none' ? null : entered.tds }),
        terms: entered.terms.trim() || null,
        items: entered.items.map((item) => ({
          rateItemId: item.rateItemId,
          description: item.description.trim() || null,
          qty: item.qty.trim(),
          ratePaise: item.ratePaise,
        })),
        milestones: entered.milestones.map((item) => ({ name: item.name.trim(), dueDate: item.dueDate || null, shareBps: item.shareBps })),
      };
      if (wo && !revisionValid(basis?.updatedAt))
        throw new ApiError(409, 'WO_CHANGED', CONFLICT_MESSAGES.WO_CHANGED);
      stage.current = wo ? 'patch' : 'create';
      const fresh = await api<WoDetail>(wo ? '/api/work-orders/' + wo.id : '/api/work-orders', {
        method: wo ? 'PATCH' : 'POST',
        headers: { 'x-expected-operator-id': openingActorId, ...(wo ? { 'if-match': JSON.stringify(basis!.updatedAt) } : {}) },
        body: wo ? body : { contractorId, ...body },
      });
      if (!wo && fresh?.id) knownCreate.current = fresh.id;
      witness.guard();
      await witness.confirm();
      verify(fresh, wo?.id);
      if (fresh.status !== 'draft' || fresh.projectId !== entered.projectId || !sameValues(fromOrder(fresh), expectedValues(entered)))
        throw new ApiError(502, 'WO_IDENTITY', RECOVERY.unexpectedReply('work order'));
      return { fresh, witness };
    },
    onSuccess: async ({ fresh, witness }) => {
      try {
        witness.guard();
      } catch (cause) {
        failed(cause);
        return;
      }
      qc.setQueryData(woKey(fresh.id), fresh);
      void Promise.all(CONTRACT_KEYS.map((key) => qc.invalidateQueries({ queryKey: key })));
      onSaved(fresh);
    },
    onError: (cause) => {
      if (!wo && stage.current === 'create' && (!(cause instanceof ApiError) || cause.status >= 500 || cause.status === 408))
        setCreateUnconfirmed(true);
      failed(cause);
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const check = async () => {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    setRecoveryError(undefined);
    const witness = observe();
    try {
      await witness.confirm();
      await refreshContext();
      witness.guard();
      const fresh = await readSaved(witness);
      witness.guard();
      if (wo && fresh && qc.getQueryState(woKey(wo.id))?.error) qc.setQueryData(woKey(wo.id), fresh);
      setPrivate(false);
      setKeep(new Set());
      setReview(fresh);
      setNeedsCheck(!!wo || createUnconfirmed);
      setIncomingChanged(false);
      save.reset();
    } catch (cause) {
      failed(cause);
    } finally {
      busy.current = false;
      if (mounted.current) setChecking(false);
    }
  };
  const adopt = async (useSaved = false) => {
    if (busy.current || !review) return;
    busy.current = true;
    setChecking(true);
    setRecoveryError(undefined);
    const witness = observe(),
      shown = review;
    try {
      const fresh = await readSaved(witness);
      if (!fresh) return;
      if (fresh.updatedAt !== shown.updatedAt || fresh.status !== shown.status) {
        setReview(fresh);
        setKeep(new Set());
        return;
      }
      if (useSaved) {
        if (!sameValues(fromOrder(fresh), expectedValues(values())))
          throw new ApiError(409, 'WO_CHANGED', CONFLICT_MESSAGES.WO_CHANGED);
        qc.setQueryData(woKey(fresh.id), fresh);
        onSaved(fresh);
        return;
      }
      if (fresh.status !== 'draft') return;
      const next = fromOrder(fresh),
        entered = values();
      for (const key of keep) (next as any)[key] = entered[key];
      apply(next);
      setBasis(fresh);
      setBaseValues(fromOrder(fresh));
      seenIncoming.current = incomingSignature;
      setIncomingChanged(false);
      setNeedsCheck(false);
      setReview(undefined);
      setKeep(new Set());
      setTried(false);
      qc.setQueryData(woKey(fresh.id), fresh);
      save.reset();
    } catch (cause) {
      failed(cause);
    } finally {
      busy.current = false;
      if (mounted.current) setChecking(false);
    }
  };
  const frozen = save.isPending || checking || focusChecking || needsCheck || !!review || incomingChanged || createUnconfirmed;
  const changedKeys = (Object.keys(VALUE_LABELS) as ValueKey[]).filter(
    (key) => baseValues && valueSignature(key, values()[key]) !== valueSignature(key, baseValues[key]),
  );
  const displayValue = (key: ValueKey, value: FormValues[ValueKey]) =>
    key === 'items'
      ? (value as FormValues['items'])
          .map(
            (item) =>
              `${item.description || rateItems.get(item.rateItemId)?.description || 'Scope item'}: ${item.qty} @ ${formatINR(item.ratePaise ?? 0)}`,
          )
          .join('; ')
      : key === 'milestones'
        ? (value as FormValues['milestones'])
            .map(
              (item) =>
                `${item.name}${item.dueDate ? ' · ' + item.dueDate : ''}${item.shareBps != null ? ' · ' + bpsLabel(item.shareBps) : ''}`,
            )
            .join('; ') || 'None'
        : key === 'projectId'
          ? (projects.find((project) => project.id === value)?.name ?? String(value))
          : key === 'rateCardId'
            ? (cards.find((card) => card.id === value)?.title ?? String(value))
            : key === 'advance'
              ? formatINR(Number(value) || 0)
              : key === 'retention' || key === 'recovery'
                ? bpsLabel(Number(value) || 0)
                : String(value ?? 'None');

  const activeProjects = projects.filter((p) => p.status === 'active' || p.id === projectId);
  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!invalid && !blocked && !busy.current) {
          busy.current = true;
          setRecoveryError(undefined);
          save.mutate(structuredClone(values()));
        }
      }}
    >
      {!concealed && <ErrorBanner error={recoveryError || save.error || contextError || identityError} />}
      {concealed && (
        <Callout title="Work order account review">
          {RECOVERY.keptHere} {RECOVERY.otherLogin('work order')}
        </Callout>
      )}
      {(needsCheck || incomingChanged || review || concealed || createUnconfirmed) && (
        <Card title={createUnconfirmed ? 'Creation needs confirmation' : 'Saved work order review'}>
          <p className="mb-3 text-sm">Your entries are kept. Check the current saved copy before continuing.</p>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="secondary"
              disabled={save.isPending || checking || focusChecking}
              loading={checking}
              onClick={() => void check()}
            >
              Check saved work order
            </Button>
            <a
              href={wo ? `/work-orders/${wo.id}` : '/work-orders'}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-blue-700 underline"
            >
              {wo ? 'Open saved work order' : 'Review work orders'}
            </a>
          </div>
          {createUnconfirmed && !knownCreate.current && (
            <p className="mt-3 text-sm">
              The creation response was not confirmed. Review the register before starting another order. This form will not create a
              duplicate.
            </p>
          )}
          {!concealed && review && (
            <section aria-label="Compare saved work order" className="mt-4 space-y-4">
              <p>Current saved status: {review.status}</p>
              <p className="text-sm">Review saved values and choose any local changes to keep. Unselected fields use the saved values.</p>
              {(Object.keys(VALUE_LABELS) as ValueKey[]).map((key) => (
                <div key={key} className="space-y-1 border-b border-slate-100 pb-3 text-sm [overflow-wrap:anywhere]">
                  <p className="font-medium">{VALUE_LABELS[key]}</p>
                  <p>Saved: {displayValue(key, fromOrder(review)[key])}</p>
                  <p>Your entry: {displayValue(key, values()[key])}</p>
                  {changedKeys.includes(key) && valueSignature(key, values()[key]) !== valueSignature(key, fromOrder(review)[key]) && (
                    <Checkbox
                      label={'Keep my changes to ' + VALUE_LABELS[key]}
                      checked={keep.has(key)}
                      onChange={(event) =>
                        setKeep((previous) => {
                          const next = new Set(previous);
                          if (event.target.checked) next.add(key);
                          else next.delete(key);
                          return next;
                        })
                      }
                    />
                  )}
                </div>
              ))}
              {sameValues(fromOrder(review), expectedValues(values())) && (
                <Button variant="secondary" disabled={checking || save.isPending || focusChecking} onClick={() => void adopt(true)}>
                  Use saved work order
                </Button>
              )}
              {wo && review.status === 'draft' && (
                <Button disabled={checking || save.isPending || focusChecking} onClick={() => void adopt()}>
                  Continue with reviewed changes
                </Button>
              )}
            </section>
          )}
        </Card>
      )}
      {!concealed && (
        <fieldset disabled={frozen} className="min-w-0 space-y-5">
          {eligible.length === 0 && (
            <Callout tone="warning" title="No contractor has a contract profile yet">
              <p>
                Add a contractor (or set the profile of one) on the{' '}
                <Link to={CONTRACTORS_PATH} className="font-medium underline">
                  Contractors
                </Link>{' '}
                page first.
              </p>
            </Callout>
          )}
          <Card title="Contractor and site" description="Who does the work, where, and the rate card the scope is priced from.">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field
                label="Contractor"
                className="sm:col-span-2"
                error={tried ? headErr.contractorId : undefined}
                hint={
                  contractor
                    ? [contractor.gstin ? `GSTIN ${contractor.gstin}` : 'Not GST registered: no GST on bills', contractor.trades]
                        .filter(Boolean)
                        .join(' · ')
                    : undefined
                }
              >
                <Select
                  value={contractorId}
                  disabled={!!wo}
                  aria-invalid={tried && !!headErr.contractorId}
                  onChange={(e) => pickContractor(e.target.value)}
                >
                  <option value="">Choose a contractor</option>
                  {eligible.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Site" className="sm:col-span-2" error={tried ? headErr.projectId : undefined}>
                <Select value={projectId} aria-invalid={tried && !!headErr.projectId} onChange={(e) => setProjectId(e.target.value)}>
                  <option value="">Choose the site</option>
                  {activeProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {projectLabel(p)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                label="Rate card"
                className="sm:col-span-2"
                error={tried ? headErr.rateCardId : undefined}
                hint={contractorId && contractorCards.length === 0 ? 'This contractor has no rate card yet.' : undefined}
              >
                <Select
                  value={rateCardId}
                  disabled={!contractorId}
                  aria-invalid={tried && !!headErr.rateCardId}
                  onChange={(e) => {
                    setRateCardId(e.target.value);
                    setItems([blankItem()]);
                  }}
                >
                  <option value="">{contractorId ? 'Choose a rate card' : 'Choose the contractor first'}</option>
                  {contractorCards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </Select>
                {/* Pass 11, 3.3: make the card here; the order's typed lines and details stay. */}
                {contractorId && contractorCards.length === 0 && (
                  <div className="mt-2">
                    <MakeRateCardButton contractorId={contractorId} onSaved={(made) => setRateCardId(made.id)} />
                  </div>
                )}
              </Field>
              <div className="sm:col-span-2">
                <span className="mb-1.5 block text-sm font-medium text-slate-700">Contract model</span>
                <SegmentedTabs
                  label="Contract model"
                  tabs={CONTRACT_MODELS.map((m) => ({
                    id: m,
                    label: CONTRACT_MODEL_LABEL[m],
                  }))}
                  value={model}
                  onChange={setModel}
                />
                {tried && headErr.model && (
                  <p role="alert" className="mt-1.5 text-label font-medium text-red-700">
                    {headErr.model}
                  </p>
                )}
              </div>
            </div>
          </Card>

          <Card title="Order" description="What the order covers and when.">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Title" className="sm:col-span-2 lg:col-span-4" error={tried ? headErr.title : undefined}>
                <Input
                  value={title}
                  maxLength={200}
                  placeholder="e.g. Brickwork, ground and first floor"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </Field>
              <Field label="Scope of work" className="sm:col-span-2 lg:col-span-4">
                <Textarea
                  rows={3}
                  maxLength={4000}
                  value={scope}
                  placeholder="What is included, drawings, material supplied by us"
                  onChange={(e) => setScope(e.target.value)}
                />
              </Field>
              <Field label="Order date">
                <Input type="date" value={woDate} onChange={(e) => setWoDate(e.target.value)} />
              </Field>
              <Field label="Start">
                <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </Field>
              <Field label="Finish by" error={tried ? headErr.endDate : undefined}>
                <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </Field>
            </div>
          </Card>

          <Card
            flush
            title={<span id="wo-items-h">Scope lines</span>}
            description={
              card ? `From ${card.title}. A rate different from the card needs the owner to accept it.` : 'Choose a rate card to add items.'
            }
            aria-labelledby="wo-items-h"
          >
            <ol className="divide-y divide-slate-200">
              {items.map((i, n) => {
                const e = tried ? itemErr(i) : ({} as Partial<ReturnType<typeof itemErr>>);
                const ri = rateItems.get(i.rateItemId);
                const override = ri && i.ratePaise != null && i.ratePaise !== ri.ratePaise;
                return (
                  <li key={i.key} className="px-4 py-4 md:px-5">
                    <fieldset className="grid gap-3 md:grid-cols-[1.75rem_minmax(0,1fr)]">
                      <legend className="sr-only">Line {n + 1}</legend>
                      <div className="flex items-center justify-between md:flex-col md:justify-start md:gap-2 md:pt-6">
                        <span className="flex size-7 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600 tabular-nums">
                          {n + 1}
                        </span>
                        <IconButton
                          icon={Trash2}
                          label={`Remove line ${n + 1}`}
                          size="sm"
                          className="md:hidden"
                          disabled={items.length <= 1}
                          onClick={() => setItems((xs) => xs.filter((x) => x.key !== i.key))}
                        />
                      </div>
                      <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1.6fr)_7.5rem_9rem_minmax(0,0.9fr)_2.25rem] lg:items-start">
                        <Field
                          compact
                          label="Rate card item"
                          error={e.rateItemId}
                          hint={ri ? `${MEASURE_TYPE_LABEL[ri.measureType]} · ${bpsLabel(ri.gstBps)} GST` : undefined}
                        >
                          <Select
                            aria-label={`Line ${n + 1} item`}
                            value={i.rateItemId}
                            disabled={!card}
                            aria-invalid={!!e.rateItemId}
                            onChange={(ev) => {
                              const x = rateItems.get(ev.target.value);
                              setItem(i.key, {
                                rateItemId: ev.target.value,
                                ratePaise: x?.ratePaise ?? null,
                                description: '',
                              });
                            }}
                          >
                            <option value="">Choose an item</option>
                            {(card?.items ?? [])
                              .filter((x) => x.active || x.id === i.rateItemId)
                              .map((x) => (
                                <option key={x.id} value={x.id}>
                                  {x.description} ({formatINR(x.ratePaise)}/{x.uom})
                                </option>
                              ))}
                          </Select>
                        </Field>
                        <Field compact label={`Quantity${ri ? ` (${ri.uom})` : ''}`} error={e.qty}>
                          <Input
                            inputMode="decimal"
                            className="text-right tabular-nums"
                            aria-label={`Line ${n + 1} quantity`}
                            aria-invalid={!!e.qty}
                            value={i.qty}
                            onChange={(ev) => setItem(i.key, { qty: ev.target.value })}
                          />
                        </Field>
                        <Field
                          compact
                          label={`Rate${ri ? ` per ${ri.uom}` : ''}`}
                          error={e.ratePaise}
                          hint={override ? `Card ${formatINR(ri.ratePaise)}: owner to accept` : undefined}
                        >
                          <MoneyInput
                            align="right"
                            aria-label={`Line ${n + 1} rate`}
                            invalid={!!e.ratePaise}
                            value={i.ratePaise}
                            onChange={(v) => setItem(i.key, { ratePaise: v })}
                            className={override ? 'ring-1 ring-amber-400' : undefined}
                          />
                        </Field>
                        <div className="flex items-end justify-between gap-3 self-stretch rounded-lg bg-slate-50 px-3 py-2 lg:flex-col lg:items-end lg:justify-center">
                          <span className="text-micro tracking-wide text-slate-500 uppercase">Amount</span>
                          <span className="font-semibold text-slate-900 tabular-nums">{formatINR(amountOf(i))}</span>
                        </div>
                        <div className="hidden md:block">
                          <IconButton
                            icon={Trash2}
                            label={`Remove line ${n + 1}`}
                            size="sm"
                            className="mt-6"
                            disabled={items.length <= 1}
                            onClick={() => setItems((xs) => xs.filter((x) => x.key !== i.key))}
                          />
                        </div>
                        <Field compact label="Description on the order (optional)" className="lg:col-span-4">
                          <Input
                            aria-label={`Line ${n + 1} description`}
                            value={i.description}
                            maxLength={300}
                            placeholder={ri?.description}
                            onChange={(ev) => setItem(i.key, { description: ev.target.value })}
                          />
                        </Field>
                      </div>
                    </fieldset>
                  </li>
                );
              })}
            </ol>
            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/60 px-4 py-2 md:px-5">
              <Button
                variant="ghost"
                size="sm"
                icon={Plus}
                disabled={!card}
                className="text-blue-700 hover:text-blue-800"
                onClick={() => setItems((xs) => [...xs, blankItem()])}
              >
                Add line
              </Button>
              <span className="text-sm text-slate-500">
                Contract value <span className="font-semibold text-slate-900 tabular-nums">{formatINR(total)}</span>
              </span>
            </div>
          </Card>
          {overrides.length > 0 && (
            <Callout
              tone="warning"
              title={`${overrides.length} ${overrides.length === 1 ? 'rate differs' : 'rates differ'} from the rate card`}
            >
              <p>The owner will be asked to say why when approving this order.</p>
            </Callout>
          )}

          <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
            <Card title="Money terms" description="Deducted from every RA bill.">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="Retention (%)"
                  error={tried ? headErr.retention : undefined}
                  hint="Held until the defects liability period ends"
                >
                  <PercentInput value={retention} invalid={tried && !!headErr.retention} onChange={setRetention} />
                </Field>
                <Field label="TDS" hint={tds === 'none' ? undefined : tds ? tdsSectionLabel(tds) : profileTds ? `As the contractor's profile: ${tdsSectionLabel(profileTds)}` : undefined}>
                  <Select value={tds} onChange={(e) => setTds(e.target.value as TdsSection | '' | 'none')}>
                    <option value="">
                      As profile
                      {profileTds ? ` (${profileTds}${tdsRates[profileTds] != null ? `, ${bpsLabel(tdsRates[profileTds]!)}` : ''})` : ''}
                    </option>
                    {TDS_SECTIONS.filter((t) => t.startsWith('194C')).map((t) => (
                      <option key={t} value={t}>
                        {TDS_SECTION_LABEL[t]}
                        {tdsRates[t] != null ? ` · ${bpsLabel(tdsRates[t]!)}` : ''}
                      </option>
                    ))}
                    <option value="none">No TDS on this order</option>
                  </Select>
                </Field>
                <Field label="Mobilisation advance" hint="Paid separately by a payment voucher">
                  <MoneyInput value={advance} onChange={setAdvance} />
                </Field>
                <Field
                  label="Recovered per bill (%)"
                  error={tried ? headErr.recovery : undefined}
                  hint="Share of each bill's gross until the advance is cleared"
                >
                  <PercentInput value={recovery} disabled={!advance} invalid={tried && !!headErr.recovery} onChange={setRecovery} />
                </Field>
              </div>
            </Card>
            <Card
              flush
              title="Milestones"
              description="Stages to track; billing stays by measurement."
              actions={
                <Button
                  variant="ghost"
                  size="sm"
                  icon={Plus}
                  className="text-blue-700 hover:text-blue-800"
                  onClick={() => setMilestones((xs) => [...xs, blankMilestone()])}
                >
                  Add
                </Button>
              }
            >
              {milestones.length === 0 ? (
                <p className="flex items-center gap-2 px-4 py-5 text-sm text-slate-500 md:px-5">
                  <Flag className="size-4 text-slate-400" aria-hidden="true" /> No milestones.
                </p>
              ) : (
                <ol className="divide-y divide-slate-100">
                  {milestones.map((m, n) => {
                    const e: { name?: string } = tried ? msErr(m) : {};
                    return (
                      <li
                        key={m.key}
                        className="grid grid-cols-[minmax(0,1fr)_2.25rem] gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_9.5rem_6rem_2.25rem] md:px-5"
                      >
                        <Field compact label="Milestone" error={e.name}>
                          <Input
                            aria-label={`Milestone ${n + 1}`}
                            value={m.name}
                            maxLength={150}
                            placeholder="e.g. Ground floor walls"
                            onChange={(ev) => setMs(m.key, { name: ev.target.value })}
                          />
                        </Field>
                        <IconButton
                          icon={Trash2}
                          label={`Remove milestone ${n + 1}`}
                          size="sm"
                          className="mt-5 sm:hidden"
                          onClick={() => setMilestones((xs) => xs.filter((x) => x.key !== m.key))}
                        />
                        <Field compact label="Due">
                          <Input
                            type="date"
                            aria-label={`Milestone ${n + 1} due`}
                            value={m.dueDate}
                            onChange={(ev) => setMs(m.key, { dueDate: ev.target.value })}
                          />
                        </Field>
                        <Field compact label="Share %">
                          <PercentInput
                            aria-label={`Milestone ${n + 1} share`}
                            value={m.shareBps}
                            onChange={(v) => setMs(m.key, { shareBps: v })}
                          />
                        </Field>
                        <IconButton
                          icon={Trash2}
                          label={`Remove milestone ${n + 1}`}
                          size="sm"
                          className="mt-5 hidden sm:inline-flex"
                          onClick={() => setMilestones((xs) => xs.filter((x) => x.key !== m.key))}
                        />
                      </li>
                    );
                  })}
                </ol>
              )}
              {tried && headErr.shares && (
                <p role="alert" className="px-4 pb-3 text-label font-medium text-red-700 md:px-5">
                  {headErr.shares}
                </p>
              )}
            </Card>
          </div>

          <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] md:items-start">
            <Card title="Terms" description="Printed on the order.">
              <Textarea rows={4} aria-label="Terms" maxLength={4000} value={terms} onChange={(e) => setTerms(e.target.value)} />
            </Card>
            <TotalsPanel
              label="Order value"
              live
              className="md:max-w-none"
              rows={[
                {
                  label: 'Contract value (before GST)',
                  value: formatINR(total),
                  emphasis: true,
                },
                {
                  label: `Retention ${retention != null && !Number.isNaN(retention) ? bpsLabel(retention) : ''}`,
                  value: 'per bill',
                  muted: true,
                },
                ...((advance ?? 0) > 0
                  ? [
                      {
                        label: 'Advance',
                        value: formatINR(advance ?? 0),
                        muted: true,
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        </fieldset>
      )}
      {!concealed && (
        <StickyBar>
          <div className="flex flex-wrap items-center gap-3">
            <p className="mr-auto text-sm text-slate-500">
              <span className="hidden sm:inline">Contract value </span>
              <span className="font-semibold text-slate-900 tabular-nums">{formatINR(total)}</span>
            </p>
            {onCancel && (
              <Button variant="secondary" disabled={save.isPending || checking || focusChecking} onClick={onCancel}>
                Cancel
              </Button>
            )}
            <Button type="submit" disabled={blocked || save.isPending || checking || focusChecking} loading={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save draft'}
            </Button>
          </div>
        </StickyBar>
      )}
    </form>
  );
}
