import { UserPlus, UsersRound } from 'lucide-react';
import { Field, Input, SegmentedTabs, Select, Textarea } from '../../components/ui';
import { useParties } from '../../masterData';
import { GST_STATES } from '../../states';
import { orNull } from './form';

export interface ClientDraft {
  mode: 'new' | 'existing';
  partyId: string;
  name: string;
  phone: string;
  pan: string;
  gstin: string;
  stateCode: string;
  address: string;
}

export const clientDraft = (over: Partial<ClientDraft> = {}): ClientDraft => ({ mode: 'new', partyId: '', name: '', phone: '', pan: '', gstin: '', stateCode: '23', address: '', ...over });

/** The API's `client`: an existing client party, or the details of a new one. */
export function clientBody(c: ClientDraft) {
  if (c.mode === 'existing') return { partyId: c.partyId };
  return {
    name: c.name.trim(),
    phone: orNull(c.phone.replace(/\s/g, '')),
    pan: orNull(c.pan.toUpperCase()),
    gstin: orNull(c.gstin.toUpperCase()),
    stateCode: c.stateCode || null,
    address: orNull(c.address),
  };
}

/** Buyer / client: a new client from the lead's details, or one already in Masters. */
export function ClientFields({ value, onChange, errors }: { value: ClientDraft; onChange: (c: ClientDraft) => void; errors: Record<string, string> }) {
  const clients = (useParties().data ?? []).filter((p) => p.type === 'client' && p.active);
  const set = (patch: Partial<ClientDraft>) => onChange({ ...value, ...patch });
  return (
    <>
      <div className="sm:col-span-2">
        <SegmentedTabs
          label="Client"
          value={value.mode}
          onChange={(mode) => set({ mode })}
          tabs={[
            { id: 'new', label: 'New client', icon: UserPlus },
            { id: 'existing', label: 'Existing client', icon: UsersRound },
          ]}
        />
      </div>
      {value.mode === 'existing' ? (
        <Field label="Client" required error={errors['client.partyId'] ?? errors.client} className="sm:col-span-2">
          <Select value={value.partyId} aria-invalid={!!errors.client} onChange={(e) => set({ partyId: e.target.value })}>
            <option value="">Choose a client</option>
            {clients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.phone ? ` · ${p.phone}` : ''}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <>
          <Field label="Name as on the agreement" required error={errors['client.name'] ?? errors.client} className="sm:col-span-2">
            <Input value={value.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Phone" error={errors['client.phone']}>
            <Input type="tel" inputMode="tel" value={value.phone} onChange={(e) => set({ phone: e.target.value })} />
          </Field>
          <Field label="PAN" hint="Needed for the sale deed and TDS on property" error={errors['client.pan']}>
            <Input value={value.pan} className="uppercase" maxLength={10} onChange={(e) => set({ pan: e.target.value })} />
          </Field>
          <Field label="GSTIN (if registered)" error={errors['client.gstin']}>
            <Input value={value.gstin} className="uppercase" maxLength={15} onChange={(e) => set({ gstin: e.target.value })} />
          </Field>
          <Field label="State" error={errors['client.stateCode']}>
            <Select value={value.stateCode} onChange={(e) => set({ stateCode: e.target.value })}>
              {GST_STATES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Address" className="sm:col-span-2" error={errors['client.address']}>
            <Textarea rows={2} value={value.address} onChange={(e) => set({ address: e.target.value })} />
          </Field>
        </>
      )}
    </>
  );
}
