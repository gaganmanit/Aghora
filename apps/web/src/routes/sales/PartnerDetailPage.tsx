import { bpsPct, can } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BadgeCheck, Building, FileBadge, IdCard, Landmark, MapPin, Pencil, Percent, Phone, RotateCcw } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { AttachmentList, FileCapture } from '../../components/Attachments';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, BackLink, Button, Callout, Card, DetailList, DocPageSkeleton, formatDate, PageHeader, toast } from '../../components/ui';
import { CommissionLedger } from './CommissionLedger';
import { LeadStageBadge } from './parts';
import { PartnerForm } from './PartnerForm';
import { KycBadge } from './PartnersPage';
import { partnerKey, PARTNERS_PATH, SALES_ROOT, type PartnerDetail } from './types';

const STEPS = { verify_kyc: 'KYC verified', reopen: 'KYC reopened' };

export function PartnerDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: partnerKey(id), queryFn: () => api<PartnerDetail>(`/api/channel-partners/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo={PARTNERS_PATH} backLabel="All channel partners" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <PartnerView p={q.data} />;
}

function PartnerView({ p }: { p: PartnerDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const fileInputId = useId();
  const [editing, setEditing] = useState(false);
  const canEdit = can(me.role, 'partners.manage');
  const canVerify = me.role === 'owner' || me.role === 'manager';
  const pending = p.status !== 'posted';
  const refresh = async (saved?: PartnerDetail) => {
    if (saved) qc.setQueryData(partnerKey(p.id), saved);
    await qc.invalidateQueries({ queryKey: SALES_ROOT });
  };
  const kyc = useMutation({
    mutationFn: (action: 'verify-kyc' | 'reopen-kyc') => api<PartnerDetail>(`/api/channel-partners/${p.id}/${action}`, { method: 'POST', body: {} }),
    onSuccess: async (saved, action) => {
      await refresh(saved);
      toast.success(action === 'verify-kyc' ? 'KYC verified' : 'KYC reopened for new papers');
    },
  });
  const missing = [!p.pan && 'PAN', p.attachments.length === 0 && 'a copy of the PAN card or KYC papers'].filter(Boolean) as string[];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={PARTNERS_PATH}>All channel partners</BackLink>}
        title={p.name}
        badge={
          p.active ? (
            <KycBadge status={p.status} />
          ) : (
            <Badge tone="slate" dot>
              Inactive
            </Badge>
          )
        }
        meta={p.firmName ? <span>{p.firmName}</span> : undefined}
        actions={
          <>
            {canEdit && (
              <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
                Edit
              </Button>
            )}
            {canVerify && !pending && (
              <Button variant="secondary" icon={RotateCcw} loading={kyc.isPending} onClick={() => kyc.mutate('reopen-kyc')}>
                Reopen KYC
              </Button>
            )}
            {canVerify && pending && (
              <Button icon={BadgeCheck} loading={kyc.isPending} disabled={missing.length > 0} onClick={() => kyc.mutate('verify-kyc')}>
                Verify KYC
              </Button>
            )}
          </>
        }
      />
      <ErrorBanner error={kyc.error} />
      {pending && (
        <Callout tone="warning" title="KYC pending" className="mb-5">
          <p>{missing.length ? `Add ${missing.join(' and ')}; then an owner or manager verifies it.` : 'Papers are attached; an owner or manager can verify KYC now.'} Commission is approved only for verified partners.</p>
        </Callout>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush title="Commission ledger" description={`${p.commissions.length} bookings brought`}>
            <div className="p-4 md:p-5">
              <CommissionLedger partnerId={p.id} rows={p.commissions} />
            </div>
          </Card>
          <Card flush title="Leads" description="Buyers this partner introduced.">
            {p.leads.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-slate-500 md:px-5">No leads yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {p.leads.map((l) => (
                  <li key={l.id}>
                    <Link to="/leads/$id" params={{ id: l.id }} className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-slate-50 md:px-5">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-slate-900">{l.name}</span>
                        <span className="text-label text-slate-500 tabular-nums">
                          {l.leadNo} · {formatDate(l.createdAt.slice(0, 10))}
                        </span>
                      </span>
                      <LeadStageBadge stage={l.stage} size="sm" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              columns={2}
              items={[
                { label: 'Phone', icon: Phone, value: <a href={`tel:${p.phone}`} className="text-blue-700 hover:underline">{p.phone}</a>, sub: p.email ?? undefined, wide: true },
                { label: 'Commission', icon: Percent, value: bpsPct(p.commissionBps ?? p.defaultCommissionBps), sub: p.commissionBps != null ? 'Own rate' : 'Company default' },
                { label: 'PAN', icon: IdCard, value: p.pan ?? <span className="font-normal text-amber-700">Not given</span>, sub: p.gstin ? `GSTIN ${p.gstin}` : undefined },
                p.reraNo && { label: 'RERA agent no.', icon: FileBadge, value: p.reraNo },
                p.bank?.accountNo && { label: 'Bank', icon: Landmark, value: `${p.bank.bankName ?? 'A/c'} ${p.bank.accountNo}`, sub: [p.bank.ifsc, p.bank.accountName].filter(Boolean).join(' · ') },
                p.address && { label: 'Address', icon: MapPin, value: <span className="font-normal whitespace-pre-wrap">{p.address}</span> },
                p.kycVerifiedAt && { label: 'KYC verified', icon: BadgeCheck, value: formatDate(p.kycVerifiedAt.slice(0, 10)), sub: p.kycVerifiedByName ?? undefined },
                p.firmName && { label: 'Firm', icon: Building, value: p.firmName },
              ]}
            />
          </Card>
          <Card title="KYC papers" description="PAN card, RERA certificate, cancelled cheque.">
            <AttachmentList files={p.attachments} empty="No papers attached yet." />
            {pending && canEdit && (
              <div className="mt-3">
                <FileCapture docType="channel_partner" docId={p.id} inputId={fileInputId} onUploaded={() => void qc.invalidateQueries({ queryKey: partnerKey(p.id) })} />
              </div>
            )}
            {!pending && <p className="mt-2 text-label text-slate-500">Reopen KYC to replace the papers.</p>}
          </Card>
          <DocHistory title="KYC history" history={p.history} created={{ at: p.createdAt }} stepLabels={STEPS} statusOf={(s) => (s === 'posted' ? 'verified' : s)} />
        </div>
      </div>
      {editing && (
        <PartnerForm
          partner={p}
          onClose={() => setEditing(false)}
          onSaved={async (saved) => {
            await refresh(saved);
            toast.success('Partner saved');
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}
