import { channelPartnerCreateSchema, TDS_SECTION_393_NOTE } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Handshake, Landmark, UserRound } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PercentInput } from '../../components/PercentInput';
import { Button, Checkbox, Drawer, Field, FormSection, Input, Textarea } from '../../components/ui';
import { useSettings } from '../../masterData';
import { fieldErrors, orNull } from './form';
import { SALES_ROOT, type PartnerDetail } from './types';

/** Register a channel partner (broker) or edit one: contact, PAN/GSTIN/RERA, bank, and an optional own commission rate. */
export function PartnerForm({ partner, onClose, onSaved }: { partner?: PartnerDetail; onClose: () => void; onSaved: (p: PartnerDetail) => void }) {
  const qc = useQueryClient();
  const defaultBps = (useSettings().data?.get('sales.commission_bps') as number | undefined) ?? 100;
  const [name, setName] = useState(partner?.name ?? '');
  const [firmName, setFirm] = useState(partner?.firmName ?? '');
  const [phone, setPhone] = useState(partner?.phone ?? '');
  const [email, setEmail] = useState(partner?.email ?? '');
  const [pan, setPan] = useState(partner?.pan ?? '');
  const [gstin, setGstin] = useState(partner?.gstin ?? '');
  const [reraNo, setRera] = useState(partner?.reraNo ?? '');
  const [address, setAddress] = useState(partner?.address ?? '');
  const [accountName, setAccName] = useState(partner?.bank?.accountName ?? '');
  const [accountNo, setAccNo] = useState(partner?.bank?.accountNo ?? '');
  const [ifsc, setIfsc] = useState(partner?.bank?.ifsc ?? '');
  const [bankName, setBankName] = useState(partner?.bank?.bankName ?? '');
  const [ownRate, setOwnRate] = useState(partner?.commissionBps != null);
  const [bps, setBps] = useState<number | null>(partner?.commissionBps ?? defaultBps);
  const [active, setActive] = useState(partner?.active ?? true);
  const [tried, setTried] = useState(false);

  const anyBank = [accountNo, ifsc, accountName, bankName].some((s) => s.trim());
  const body = {
    name: name.trim(),
    firmName: orNull(firmName),
    phone: phone.replace(/\s/g, ''),
    email: orNull(email),
    pan: orNull(pan.toUpperCase()),
    gstin: orNull(gstin.toUpperCase()),
    reraNo: orNull(reraNo),
    address: orNull(address),
    bank: anyBank ? { accountNo: accountNo.trim(), ifsc: ifsc.trim().toUpperCase(), ...(accountName.trim() ? { accountName: accountName.trim() } : {}), ...(bankName.trim() ? { bankName: bankName.trim() } : {}) } : null,
    commissionBps: ownRate ? bps : null,
    active,
  };
  const parsed = channelPartnerCreateSchema.safeParse(body);
  const errors = tried ? fieldErrors(parsed.error) : {};
  const kycFields = partner && partner.status === 'posted' && (body.pan !== partner.pan || body.gstin !== partner.gstin || JSON.stringify(body.bank) !== JSON.stringify(partner.bank));
  const save = useMutation({
    mutationFn: () => (partner ? api<PartnerDetail>(`/api/channel-partners/${partner.id}`, { method: 'PATCH', body }) : api<PartnerDetail>('/api/channel-partners', { method: 'POST', body })),
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      onSaved(p);
    },
  });

  return (
    <Drawer
      width="lg"
      title={partner ? `Edit ${partner.name}` : 'New channel partner'}
      description="Brokers who bring buyers; their commission accrues on each booking they bring."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="partner-form" icon={Handshake} loading={save.isPending}>
            {partner ? 'Save partner' : 'Add partner'}
          </Button>
        </>
      }
    >
      <form
        id="partner-form"
        noValidate
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (parsed.success) save.mutate();
        }}
      >
        <ErrorBanner error={save.error} />
        <FormSection title="Partner" icon={UserRound}>
          <Field label="Name" required error={errors.name}>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Firm" error={errors.firmName}>
            <Input value={firmName} onChange={(e) => setFirm(e.target.value)} />
          </Field>
          <Field label="Phone" required error={errors.phone}>
            <Input type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label="Email" error={errors.email}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="PAN" hint={`Needed for TDS under 194H (${TDS_SECTION_393_NOTE}) and for KYC`} error={errors.pan}>
            <Input value={pan} className="uppercase" maxLength={10} onChange={(e) => setPan(e.target.value)} />
          </Field>
          <Field label="GSTIN" error={errors.gstin}>
            <Input value={gstin} className="uppercase" maxLength={15} onChange={(e) => setGstin(e.target.value)} />
          </Field>
          <Field label="RERA agent registration" error={errors.reraNo}>
            <Input value={reraNo} onChange={(e) => setRera(e.target.value)} />
          </Field>
          <div className="space-y-2">
            <Checkbox label="Own commission rate" description={`Default ${defaultBps / 100}% of the agreement value`} checked={ownRate} onChange={(e) => setOwnRate(e.target.checked)} />
            {ownRate && (
              <Field label="Commission" error={errors.commissionBps}>
                <PercentInput value={bps} onChange={setBps} />
              </Field>
            )}
          </div>
          <Field label="Address" className="sm:col-span-2" error={errors.address}>
            <Textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} />
          </Field>
        </FormSection>
        <FormSection title="Bank account" icon={Landmark} description="Commission is paid here.">
          <Field label="Account number" error={errors['bank.accountNo']}>
            <Input inputMode="numeric" value={accountNo} onChange={(e) => setAccNo(e.target.value)} />
          </Field>
          <Field label="IFSC" error={errors['bank.ifsc']}>
            <Input value={ifsc} className="uppercase" maxLength={11} onChange={(e) => setIfsc(e.target.value)} />
          </Field>
          <Field label="Account name" error={errors['bank.accountName']}>
            <Input value={accountName} onChange={(e) => setAccName(e.target.value)} />
          </Field>
          <Field label="Bank" error={errors['bank.bankName']}>
            <Input value={bankName} onChange={(e) => setBankName(e.target.value)} />
          </Field>
        </FormSection>
        {partner && <Checkbox label="Active" description="Inactive partners cannot be picked on new leads or bookings." checked={active} onChange={(e) => setActive(e.target.checked)} />}
        {kycFields && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Changing PAN, GSTIN or bank details sends KYC back for verification.</p>}
      </form>
    </Drawer>
  );
}
