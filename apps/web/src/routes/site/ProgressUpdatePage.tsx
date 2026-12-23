import { useQuery } from '@tanstack/react-query';
import { CalendarCheck, Flag, MessageCircle, Milestone, Printer } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { AttachmentList } from '../../components/Attachments';
import { useSearchParam } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, buttonClass, Card, Field, formatDate, formatDateShort, Input, LoadingState, PageHeader, Select } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { shiftDays, todayIst } from '../../workflow';
import { DPR_PATH } from './types';

/** GET /api/projects/:id/progress-update: no money, rates or contractor payments. */
export interface ProgressUpdate {
  project: { code: string; name: string };
  from: string;
  to: string;
  days: Array<{ date: string; work: string[] }>;
  stagesDone: Array<{ name: string; date: string }>;
  /** Pass 8, 3.8: the next pending stages of the site's open orders, by due date. */
  nextStages?: Array<{ name: string; plannedDate: string | null }>;
  photos: Array<{ id: string; caption: string; date: string }>;
  client: { name: string; mobile: string | null } | null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** An Indian mobile as wa.me wants it (91 and ten digits), or null. */
export function waNumber(mobile: string | null | undefined): string | null {
  const digits = (mobile ?? '').replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return digits;
  return null;
}

/** The plain-text summary that goes in the WhatsApp message. */
export function updateText(u: ProgressUpdate): string {
  const out = [`${u.project.name} (${u.project.code}): progress ${formatDateShort(u.from)} to ${formatDateShort(u.to)}`, ''];
  for (const d of u.days) if (d.work.length) out.push(`${formatDateShort(d.date)}: ${d.work.join('; ')}`);
  if (!u.days.some((d) => d.work.length)) out.push('No work reported this week.');
  if (u.stagesDone.length) out.push('', `Stages done: ${u.stagesDone.map((s) => `${s.name} (${formatDateShort(s.date)})`).join(', ')}`);
  if (u.nextStages?.length) out.push('', `Next stages: ${u.nextStages.map((s) => (s.plannedDate ? `${s.name}, planned ${formatDateShort(s.plannedDate)}` : s.name)).join('; ')}`);
  if (u.photos.length) out.push('', `${u.photos.length} site ${u.photos.length === 1 ? 'photo follows' : 'photos follow'}.`);
  return out.join('\n');
}

/**
 * The week's progress for a turnkey client, from submitted daily reports: work by day, stages
 * done and site photos. The office prints it or sends it on WhatsApp (wa.me with the text filled
 * in, to the client's mobile when the booking has one). Never money.
 */
export function ProgressUpdatePage() {
  const projects = useProjects();
  const today = todayIst();
  const linkedProject = useSearchParam('projectId');
  const linkedTo = useSearchParam('to');
  const [chosen, setChosen] = useState(() => linkedProject ?? '');
  const [to, setTo] = useState(() => (linkedTo && ISO.test(linkedTo) && linkedTo <= today ? linkedTo : today));
  const rows = projects.data ?? [];
  const projectId = rows.some((p) => p.id === chosen) ? chosen : (rows[0]?.id ?? '');
  const from = ISO.test(to) ? shiftDays(to, -6) : '';
  const q = useQuery({
    queryKey: ['progress-update', projectId, from, to],
    queryFn: () => api<ProgressUpdate>(`/api/projects/${projectId}/progress-update?from=${from}&to=${to}`, { cache: 'no-store' }),
    enabled: !!projectId && ISO.test(to),
    retry: false,
  });
  const u = q.data;
  const number = waNumber(u?.client?.mobile);
  const href = u ? `https://wa.me/${number ?? ''}?text=${encodeURIComponent(updateText(u))}` : undefined;

  return (
    <div>
      <div className="print:hidden">
        <PageHeader
          eyebrow={<BackLink to={DPR_PATH}>Daily reports</BackLink>}
          title="Client progress update"
          description="A week of work, stages done and site photos from submitted daily reports. No amounts or rates."
          actions={
            u && (
              <>
                <Button variant="secondary" icon={Printer} onClick={() => window.print()}>
                  Print
                </Button>
                <a href={href} target="_blank" rel="noreferrer" className={buttonClass()} aria-label={number && u.client ? `Send on WhatsApp to ${u.client.name}` : 'Send on WhatsApp'}>
                  <MessageCircle className="size-4" aria-hidden="true" />
                  Send on WhatsApp
                </a>
              </>
            )
          }
        />
        <Card className="mb-5">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
            <Field label="Project">
              <Select value={projectId} onChange={(e) => setChosen(e.target.value)}>
                {rows.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Week ending">
              <Input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
          {u && !number && (
            <p className="mt-3 text-label text-slate-500">
              {u.client ? `${u.client.name} has no mobile number on record` : 'No turnkey client is booked on this project'}, so WhatsApp asks whom to send it to.
            </p>
          )}
        </Card>
        <ErrorBanner error={projects.error ?? q.error} />
      </div>
      {q.isPending && !!projectId && <LoadingState />}
      {u && (
        <article aria-label="Progress update" className="space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {u.project.name} ({u.project.code})
            </h2>
            <p className="text-sm text-slate-600">
              Progress from {formatDate(u.from)} to {formatDate(u.to)}
            </p>
          </div>
          <Card title="Work done" titleId="pu-days-h" aria-labelledby="pu-days-h" bodyClassName="p-0">
            <ol className="divide-y divide-slate-100">
              {u.days.map((d) => (
                <li key={d.date} className="grid gap-1 px-4 py-3 sm:grid-cols-[7rem_minmax(0,1fr)] md:px-5">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-slate-700 tabular-nums">
                    <CalendarCheck className="size-4 text-slate-400" aria-hidden="true" />
                    {formatDateShort(d.date)}
                  </span>
                  {d.work.length ? (
                    <ul className="space-y-0.5 text-sm text-slate-900">
                      {d.work.map((w, n) => (
                        <li key={n}>{w}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-sm text-slate-400">No report</span>
                  )}
                </li>
              ))}
            </ol>
          </Card>
          {u.stagesDone.length > 0 && (
            <Card title="Stages done" bodyClassName="p-0">
              <ul className="divide-y divide-slate-100">
                {u.stagesDone.map((s) => (
                  <li key={`${s.name}-${s.date}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm md:px-5">
                    <span className="flex items-center gap-2 font-medium text-slate-900">
                      <Flag className="size-4 text-emerald-600" aria-hidden="true" />
                      {s.name}
                    </span>
                    <span className="text-slate-500 tabular-nums">{formatDateShort(s.date)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {!!u.nextStages?.length && (
            <Card title="Next stages" titleId="pu-next-h" aria-labelledby="pu-next-h" bodyClassName="p-0">
              <ul className="divide-y divide-slate-100">
                {u.nextStages.map((s) => (
                  <li key={`${s.name}-${s.plannedDate ?? ''}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm md:px-5">
                    <span className="flex items-center gap-2 font-medium text-slate-900">
                      <Milestone className="size-4 text-blue-600" aria-hidden="true" />
                      {s.name}
                    </span>
                    <span className="text-slate-500 tabular-nums">{s.plannedDate ? `Planned ${formatDateShort(s.plannedDate)}` : 'No date yet'}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card title="Site photos" description={u.photos.length ? `The latest ${u.photos.length}` : undefined}>
            <AttachmentList
              empty="No photos on this week's reports."
              files={u.photos.map((p) => ({ id: p.id, filename: `${p.caption}, ${formatDateShort(p.date)}`, mime: 'image/jpeg', size: 0, uploadedBy: '', at: p.date }))}
            />
          </Card>
        </article>
      )}
    </div>
  );
}
