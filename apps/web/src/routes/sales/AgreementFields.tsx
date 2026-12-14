import {
  AGREEMENT_ITEM_LABEL,
  agreementLinePaise,
  formatINR,
  TIER_LABEL,
  type AgreementDraft,
  type AgreementField,
  type AgreementItem,
} from '@aghora/shared';
import { ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Card, Field, Input, Select, Textarea } from '../../components/ui';
import { areaText } from './form';
import type { QuoteDetail, QuoteTierLine } from './types';

type EditorProps = {
  draft: AgreementDraft;
  update: (patch: Partial<AgreementDraft>) => void;
  errors: Record<string, string>;
};
const kinds = Object.keys(AGREEMENT_ITEM_LABEL) as AgreementItem['kind'][];
const placeholders = {
  product: 'e.g. Kitchen sink, brand and model',
  service: 'e.g. Landscape design',
  upgrade: 'e.g. Marble instead of vitrified tiles',
  credit: 'e.g. Client supplies the doors',
};
const units = { product: 'piece', service: 'job', upgrade: 'sq ft', credit: 'item' };
function lineBreakdown(item: AgreementItem) {
  try {
    return formatINR(agreementLinePaise(item));
  } catch {
    return '—';
  }
}

interface PackageWording {
  quote: Pick<QuoteDetail, 'docNo' | 'version'>;
  tier: Pick<QuoteTierLine, 'tier' | 'specs'>;
}

/** Read-only quotation reference. Free text never supplies an allowance or changes the draft. */
function PackageWordingComparison({ wording, item, index }: { wording: PackageWording; item: Pick<AgreementItem, 'allowancePaise' | 'unit'>; index: number }) {
  const allowance = Number.isSafeInteger(item.allowancePaise) && item.allowancePaise >= 0 ? formatINR(item.allowancePaise) : '—';
  return <details className="mt-3 min-w-0 basis-full rounded-lg border border-slate-200 bg-slate-50/60 print:hidden">
    <summary className="min-h-11 cursor-pointer rounded-lg px-3 py-2.5 text-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-500">Compare package wording</summary>
    <section aria-label={`Package wording for upgrade ${index + 1}`} className="min-w-0 space-y-3 border-t border-slate-200 p-3 text-sm">
      <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
        <div className="min-w-0"><dt className="text-label text-slate-500">Quotation</dt><dd className="font-medium text-slate-800 wrap-anywhere">{wording.quote.docNo ?? 'Draft quotation'} · Version {wording.quote.version}</dd></div>
        <div className="min-w-0"><dt className="text-label text-slate-500">Package</dt><dd className="font-medium text-slate-800">{TIER_LABEL[wording.tier.tier]}</dd></div>
        <div className="min-w-0 sm:col-span-2"><dt className="text-label text-slate-500">Negotiated included allowance</dt><dd className="font-medium text-slate-800 wrap-anywhere">{allowance} per {item.unit || 'unit'} before GST</dd></div>
      </dl>
      <p className="text-slate-600">The allowance is entered separately from the package wording.</p>
      {wording.tier.specs.length ? <dl className="space-y-3 border-t border-slate-200 pt-3">
        {wording.tier.specs.map((spec, i) => <div key={i} className="grid min-w-0 gap-1 sm:grid-cols-[minmax(0,8rem)_minmax(0,1fr)]">
          <dt className="font-medium whitespace-pre-wrap text-slate-700 wrap-anywhere">{spec.label}</dt>
          <dd className="min-w-0 whitespace-pre-wrap text-slate-700 wrap-anywhere">{spec.value}</dd>
        </div>)}
      </dl> : <p className="text-slate-600">No specification wording recorded for this package.</p>}
    </section>
  </details>;
}

export function PriceItems({ draft, update, errors, wording }: EditorProps & { wording: PackageWording }) {
  const { items } = draft;
  const pendingFocus = useRef<number | null>(null);
  // Focus in the same commit. Delayed focus can steal the first keystroke from a price input.
  useLayoutEffect(() => {
    if (pendingFocus.current !== null) document.getElementById('agreement-item-' + pendingFocus.current)?.focus();
    pendingFocus.current = null;
  }, [items.length]);
  const add = (kind: AgreementItem['kind']) => {
    update({ items: [...items, { kind, qty: '1', unit: units[kind], description: '', ratePaise: 0, allowancePaise: 0 }] });
    pendingFocus.current = items.length;
  };
  return (
    <Card
      title="Products and services"
      description="Use an upgrade for a replacement. Enter both rates before GST to charge only the difference."
      bodyClassName="space-y-4"
    >
      <div className="flex flex-wrap gap-2">
        {kinds.map((k) => (
          <Button size="sm" key={k} variant="secondary" icon={Plus} onClick={() => add(k)} disabled={items.length >= 100}>
            Add {k}
          </Button>
        ))}
      </div>
      {items.map((item, i) => {
        const change = (patch: Partial<AgreementItem>) => update({ items: items.map((x, n) => (n === i ? { ...x, ...patch } : x)) });
        const err = (key: keyof AgreementItem) => errors['items.' + i + '.' + key];
        return (
          <section
            key={i}
            aria-label={AGREEMENT_ITEM_LABEL[item.kind] + ' ' + (i + 1)}
            className="rounded-xl border border-slate-200 p-3 md:p-4"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <Select
                aria-label={'Line ' + (i + 1) + ' type'}
                value={item.kind}
                onChange={(e) => change({ kind: e.target.value as AgreementItem['kind'], allowancePaise: 0 })}
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {AGREEMENT_ITEM_LABEL[k]}
                  </option>
                ))}
              </Select>
              <div className="flex items-center gap-1">
                <strong className="text-slate-900 tabular-nums">{lineBreakdown(item)}</strong>
                <Button
                  variant="ghost"
                  icon={Trash2}
                  size="sm"
                  aria-label={'Remove line ' + (i + 1)}
                  onClick={() => update({ items: items.filter((_, n) => n !== i) })}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Field label="Description" className="col-span-full" error={err('description')}>
                <Input
                  id={'agreement-item-' + i}
                  maxLength={500}
                  value={item.description}
                  placeholder={placeholders[item.kind]}
                  onChange={(e) => change({ description: e.target.value })}
                />
              </Field>
              <Field label="Quantity" error={err('qty')}>
                <Input inputMode="decimal" value={item.qty} onChange={(e) => change({ qty: areaText(e.target.value) })} />
              </Field>
              <Field label="Unit" error={err('unit')}>
                <Input maxLength={30} value={item.unit} onChange={(e) => change({ unit: e.target.value })} />
              </Field>
              <Field label="Unit price" error={err('ratePaise')}>
                <MoneyInput
                  aria-label="Unit price"
                  placeholder="0.00"
                  value={item.ratePaise === 0 ? null : item.ratePaise}
                  onChange={(v) => change({ ratePaise: v ?? 0 })}
                />
              </Field>
              {item.kind === 'upgrade' && (
                <Field label="Included per unit" error={err('allowancePaise')}>
                  <MoneyInput
                    aria-label="Included per unit"
                    placeholder="0.00"
                    value={item.allowancePaise === 0 ? null : item.allowancePaise}
                    onChange={(v) => change({ allowancePaise: v ?? 0 })}
                  />
                </Field>
              )}
            </div>
            {item.kind === 'upgrade' && <PackageWordingComparison wording={wording} item={item} index={i} />}
          </section>
        );
      })}
    </Card>
  );
}

export function Sections({ draft, update, errors }: EditorProps) {
  const { segments } = draft;
  const [editing, setEditing] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (editing !== null) document.getElementById('agreement-section-' + editing)?.focus();
  }, [editing]);
  const edit = setEditing;
  const add = () => {
    update({ segments: [...segments, { title: '', text: '' }] });
    edit(segments.length);
  };
  const move = (i: number, delta: number) => {
    const next = [...segments];
    next.splice(i + delta, 0, ...next.splice(i, 1));
    update({ segments: next });
    setEditing(null);
  };
  return (
    <Card
      title="Agreement sections"
      description="Edit the wording or move sections into the order you want in the PDF."
      actions={
        <Button icon={Plus} variant="secondary" size="sm" disabled={segments.length >= 50} onClick={add}>
          Add section
        </Button>
      }
      flush
    >
      <ol className="divide-y divide-slate-200">
        {segments.map((segment, i) => {
          const errorTitle = errors['segments.' + i + '.title'];
          const errorText = errors['segments.' + i + '.text'];
          const editText = editing === i || !!errorTitle || !!errorText;
          const change = (patch: Partial<typeof segment>) => update({ segments: segments.map((x, n) => (n === i ? { ...x, ...patch } : x)) });
          return (
            <li key={i} className="space-y-2 p-4 md:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="min-w-0 flex-1 basis-40 font-semibold text-slate-900 [overflow-wrap:anywhere]">
                  {i + 1}. {segment.title || 'New section'}
                </h3>
                <div className="flex items-center">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={ArrowUp}
                    disabled={i === 0}
                    aria-label={'Move section ' + (i + 1) + ' up'}
                    onClick={() => move(i, -1)}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={ArrowDown}
                    disabled={i === segments.length - 1}
                    aria-label={'Move section ' + (i + 1) + ' down'}
                    onClick={() => move(i, 1)}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    aria-label={'Delete section ' + (i + 1)}
                    disabled={segments.length === 1}
                    onClick={() => {
                      if (segment.text && !window.confirm('Remove this section from the agreement?')) return;
                      update({ segments: segments.filter((_, n) => i !== n) });
                      setEditing(null);
                    }}
                  />
                  {editText ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Check}
                      disabled={!segment.title.trim() || !segment.text.trim()}
                      onClick={() => setEditing(null)}
                    >
                      Done
                    </Button>
                  ) : (
                    <Button size="sm" variant="secondary" icon={Pencil} aria-label={'Edit section ' + (i + 1)} onClick={() => edit(i)}>
                      Edit
                    </Button>
                  )}
                </div>
              </div>
              {editText ? (
                <>
                  <Field label="Section title" error={errorTitle}>
                    <Input
                      id={'agreement-section-' + i}
                      value={segment.title}
                      maxLength={140}
                      onChange={(e) => change({ title: e.target.value })}
                    />
                  </Field>
                  <Field label="Section text" error={errorText}>
                    <Textarea rows={6} maxLength={4000} value={segment.text} onChange={(e) => change({ text: e.target.value })} />
                  </Field>
                </>
              ) : (
                <p className="text-sm leading-6 whitespace-pre-wrap text-slate-700 [overflow-wrap:anywhere]">{segment.text}</p>
              )}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

const detailGroups: [string, [AgreementField, string][]][] = [
  [
    'Client and site',
    [
      ['clientAddress', 'Client address'],
      ['site', 'Site and plot number'],
      ['number', 'Agreement number'],
      ['date', 'Agreement date'],
      ['place', 'Place of signing'],
    ],
  ],
  [
    'Aghora Buildcon',
    [
      ['partner', 'Authorised partner'],
      ['office', 'Office address'],
      ['contact', 'Phone or email'],
      ['gstin', 'GSTIN'],
    ],
  ],
  [
    'Drawings and timeline',
    [
      ['drawings', 'Drawing register and revision'],
      ['designer', 'Designer'],
      ['engineer', 'Structural engineer'],
      ['months', 'Duration in months'],
      ['startDate', 'Start date'],
      ['completionDate', 'Completion date'],
    ],
  ],
];
export function AgreementDetails({ draft, update, errors }: EditorProps) {
  return (
    <>
      {detailGroups.map(([group, fields]) => (
        <Card key={group} title={group} bodyClassName="grid gap-4 sm:grid-cols-2">
          {fields.map(([key, label]) => (
            <Field
              key={key}
              label={label}
              error={errors['details.' + key]}
              className={['site', 'clientAddress', 'drawings', 'office'].includes(key) ? 'sm:col-span-2' : ''}
            >
              <Input
                value={draft.details[key]}
                type={key.toLowerCase().endsWith('date') ? 'date' : 'text'}
                inputMode={key === 'months' ? 'numeric' : undefined}
                onChange={(e) => update({ details: { ...draft.details, [key]: e.target.value } })}
              />
            </Field>
          ))}
        </Card>
      ))}
    </>
  );
}

export function AgreementPreview({ draft, wording }: Pick<EditorProps, 'draft'> & { wording: PackageWording }) {
  return (
    <Card title="Home Construction Agreement" bodyClassName="space-y-5 text-sm leading-6 text-slate-700 [overflow-wrap:anywhere]">
      {detailGroups.map(([group, fields]) => (
        <div key={group}>
          <h3 className="font-semibold text-slate-900">{group}</h3>
          {fields.map(([key, label]) =>
            draft.details[key] ? (
              <p key={key}>
                <span className="text-slate-500">{label} · </span>
                {draft.details[key]}
              </p>
            ) : null,
          )}
        </div>
      ))}
      {draft.items.length > 0 && (
        <div>
          <h3 className="font-semibold text-slate-900">Negotiated changes before GST</h3>
          {draft.items.map((item, i) => (
            <div key={i} className="mt-2 flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-2">
              <div>
                <p>
                  {AGREEMENT_ITEM_LABEL[item.kind]} · {item.description}
                </p>
                <p className="text-slate-500">
                  {item.qty} {item.unit} × {Number.isSafeInteger(item.ratePaise) ? formatINR(item.ratePaise) : '—'}
                  {item.kind === 'upgrade' &&
                    Number.isSafeInteger(item.allowancePaise) &&
                    ' less ' + formatINR(item.allowancePaise) + ' per unit'}
                </p>
              </div>
              <strong>{lineBreakdown(item)}</strong>
              {item.kind === 'upgrade' && <PackageWordingComparison wording={wording} item={item} index={i} />}
            </div>
          ))}
        </div>
      )}
      {draft.segments.map((s, i) => (
        <div key={i}>
          <h3 className="font-semibold text-slate-900">
            {i + 1}. {s.title}
          </h3>
          <p className="whitespace-pre-wrap">{s.text}</p>
        </div>
      ))}
      <p className="border-t border-slate-200 pt-4 font-medium">Signatures · Client and authorised partner for Aghora Buildcon</p>
    </Card>
  );
}
