import { GST_STATE_CODES, PARTY_STATE_NOTE } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Drawer, Field, Input, Select, toast } from '../../components/ui';

interface QuickParty {
  id: string;
  name: string;
  gstin: string | null;
  stateCode: string | null;
}

/**
 * Pass 11, 1.5: a party's state and GSTIN in a side panel, from an order or a bill. The form
 * behind it stays as typed; saving refreshes the party lists so the form sees the new state.
 */
export function PartyQuickEdit({ party, onClose, onSaved }: { party: QuickParty; onClose: () => void; onSaved?: () => void }) {
  const qc = useQueryClient();
  const [stateCode, setStateCode] = useState(party.stateCode ?? '');
  const [gstin, setGstin] = useState(party.gstin ?? '');
  const typedGstin = gstin.trim().toUpperCase();
  const gstinChanged = typedGstin !== (party.gstin ?? '');
  const save = useMutation({
    mutationFn: () =>
      api(`/api/parties/${party.id}`, {
        method: 'PATCH',
        // A GSTIN carries its state in its first two digits.
        body: gstinChanged && typedGstin ? { gstin: typedGstin, stateCode: typedGstin.slice(0, 2) } : gstinChanged ? { gstin: null, stateCode } : { stateCode },
      }),
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['parties'] }), qc.invalidateQueries({ queryKey: ['vendors'] })]);
      toast.success('State saved', party.name);
      onSaved?.();
      onClose();
    },
  });
  const ready = gstinChanged && typedGstin ? typedGstin.length === 15 : /^\d{2}$/.test(stateCode);
  return (
    <Drawer
      title={`${party.name}: state and GSTIN`}
      description="The state decides whether GST is split into CGST and SGST, or charged as IGST."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={MapPin} loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="State" hint={PARTY_STATE_NOTE}>
          <Select value={stateCode} disabled={gstinChanged && !!typedGstin} onChange={(e) => setStateCode(e.target.value)}>
            <option value="">Choose the state</option>
            {GST_STATE_CODES.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="GSTIN" hint="Leave blank if the party is not registered. A GSTIN sets the state itself.">
          <Input className="uppercase" maxLength={15} value={gstin} onChange={(e) => setGstin(e.target.value)} />
        </Field>
        <ErrorBanner error={save.error} />
      </div>
    </Drawer>
  );
}

/** The button an order or a bill shows while its vendor has no state. */
export function SetPartyStateButton({ party, label = "Set the vendor's state" }: { party: QuickParty; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" size="sm" icon={MapPin} onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && <PartyQuickEdit party={party} onClose={() => setOpen(false)} />}
    </>
  );
}
