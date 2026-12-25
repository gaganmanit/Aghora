import { zodResolver } from '@hookform/resolvers/zod';
import { normaliseIndianMobile, ROLES } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { UserRound } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api } from '../api';
import { ErrorBanner } from '../components/ErrorBanner';
import { Button, Dialog, Field, Input, Select, toast } from '../components/ui';

type Role = (typeof ROLES)[number];

interface EditableUser {
  id: string;
  name: string;
  phone: string | null;
  ssoUsername: string | null;
  role: Role;
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** Pass 11, 4.3 (research R3, U4): name, phone and role. A new phone signs the user out everywhere. */
const editSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  phone: z
    .string()
    .trim()
    .transform((p) => (p === '' ? '' : normaliseIndianMobile(p)))
    .pipe(z.string().regex(/^(\+?\d{10,15})?$/, 'Phone must be 10 to 15 digits')),
  role: z.enum(ROLES),
});
type EditValues = z.input<typeof editSchema>;

export function UserEditDialog({ user, onClose }: { user: EditableUser; onClose: () => void }) {
  const qc = useQueryClient();
  const sso = user.ssoUsername !== null;
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: { name: user.name, phone: user.phone ?? '', role: user.role },
  });
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/api/users/${user.id}`, { method: 'PATCH', body }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['users'] });
      toast.success('User saved');
      onClose();
    },
  });
  const submit = handleSubmit((raw) => {
    const v = editSchema.parse(raw);
    const body: Record<string, unknown> = {};
    if (v.name !== user.name) body.name = v.name;
    if (!sso && v.phone !== '' && v.phone !== user.phone) body.phone = v.phone;
    if (v.role !== user.role) body.role = v.role;
    if (Object.keys(body).length === 0) return onClose();
    save.mutate(body);
  });
  return (
    <Dialog title={`Edit ${user.name}`} description="A new phone number signs them out everywhere. They sign in again with it." icon={UserRound} onClose={onClose}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <ErrorBanner error={save.error} setError={setError as never} shownBelow={['PHONE_TAKEN']} />
        <Field label="Name" error={errors.name?.message}>
          <Input aria-invalid={!!errors.name} {...register('name')} />
        </Field>
        {!sso && (
          <Field label="Phone (login)" hint="10-digit mobile number. +91 is not needed." error={errors.phone?.message}>
            <Input inputMode="tel" autoComplete="off" aria-invalid={!!errors.phone} {...register('phone')} />
          </Field>
        )}
        <Field label="Role" error={errors.role?.message}>
          <Select {...register('role')}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {cap(r)}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            Save changes
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
