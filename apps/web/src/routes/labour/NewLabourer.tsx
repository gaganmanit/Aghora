import { LABOUR_SKILL_LABEL, LABOUR_SKILLS, type LabourSkill } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Dialog, Field, Input, Select, toast } from '../../components/ui';

export interface NewLabourerRow {
  id: string;
  name: string;
  phone: string | null;
  skill: LabourSkill | null;
}

/**
 * Pass 9, 4.1 (research L1, U3): a labourer who has just arrived, added from the attendance
 * screen by whoever marks attendance on the site. Name, phone (optional) and skill; no rate. The
 * office sets the daily rate before his wages are worked out.
 */
export function NewLabourerDialog({ projectId, onClose, onAdded }: { projectId: string; onClose: () => void; onAdded?: (row: NewLabourerRow) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [skill, setSkill] = useState<LabourSkill | ''>('');
  const me = useMe().data;
  // Review I-4: one id per labourer meant, kept while the phone retries; a refusal saved nothing.
  const requestId = useRef(crypto.randomUUID());
  const add = useMutation({
    retry: false,
    mutationFn: (confirmDuplicate: boolean) =>
      api<NewLabourerRow>(`/api/projects/${projectId}/labourers`, {
        method: 'POST',
        body: {
          name: name.trim(),
          skill,
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          requestId: requestId.current,
          ...(me ? { expectedOperatorId: me.id } : {}),
          ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
        },
      }),
    onError: (error) => {
      if (error instanceof ApiError && [400, 403, 409, 422].includes(error.status)) requestId.current = crypto.randomUUID();
    },
    onSuccess: async (row) => {
      await qc.invalidateQueries({ queryKey: ['parties', 'labour'] });
      toast.success(`${row.name} added. Mark his attendance below.`);
      onAdded?.(row);
      onClose();
    },
  });
  // Review I-4: the same name is already on the labour list; ask before adding a second.
  const duplicate = add.error instanceof ApiError && add.error.code === 'LABOURER_POSSIBLE_DUPLICATE' ? add.error.message : null;
  const ready = name.trim().length >= 2 && !!skill && (!phone.trim() || /^\+?\d{10,15}$/.test(phone.trim()));
  return (
    <Dialog
      title="New labourer"
      icon={UserPlus}
      description="The office sets the daily rate. You can mark him present as soon as he is added."
      onClose={onClose}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" className="min-h-12 sm:min-h-10" onClick={onClose}>
            Cancel
          </Button>
          {duplicate ? (
            <Button className="min-h-12 sm:min-h-10" loading={add.isPending} disabled={!ready} onClick={() => add.mutate(true)}>
              Add anyway
            </Button>
          ) : (
            <Button className="min-h-12 sm:min-h-10" loading={add.isPending} disabled={!ready} onClick={() => add.mutate(false)}>
              Add labourer
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={add.error} shownBelow={['LABOURER_POSSIBLE_DUPLICATE']} />
        {duplicate && <Callout tone="warning">{duplicate}</Callout>}
        <Field label="Name" required>
          <Input className="min-h-12 text-base md:min-h-10" value={name} maxLength={150} autoComplete="off" onChange={(e) => (add.reset(), setName(e.target.value))} />
        </Field>
        <Field label="Skill" required>
          <Select className="min-h-12 text-base md:min-h-10" value={skill} onChange={(e) => setSkill(e.target.value as LabourSkill)}>
            <option value="">Choose…</option>
            {LABOUR_SKILLS.map((k) => (
              <option key={k} value={k}>
                {LABOUR_SKILL_LABEL[k]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Phone (optional)" hint="Ten digits. Used only for his wage slip on WhatsApp.">
          <Input className="min-h-12 text-base md:min-h-10" type="tel" inputMode="tel" value={phone} maxLength={15} onChange={(e) => setPhone(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
