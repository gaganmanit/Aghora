import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api } from '../api';
import { ErrorBanner } from '../components/ErrorBanner';
import { Button, Dialog, Field, Input, toast } from '../components/ui';

/** Pass 11, 4.3 (research R3, U4): the owner sets a new password, typed twice. */
const resetSchema = z
  .object({
    password: z.string().min(8, 'Password must be at least 8 characters').max(200),
    again: z.string(),
  })
  .refine((v) => v.password === v.again, { path: ['again'], message: 'The two passwords are not the same.' });
type ResetValues = z.input<typeof resetSchema>;

export function PasswordResetDialog({ user, onClose }: { user: { id: string; name: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ResetValues>({ resolver: zodResolver(resetSchema), defaultValues: { password: '', again: '' } });
  const save = useMutation({
    mutationFn: (password: string) => api(`/api/users/${user.id}`, { method: 'PATCH', body: { password } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['users'] });
      toast.success('Password reset', `${user.name} is signed out everywhere. Share the new password with them.`);
      onClose();
    },
  });
  return (
    <Dialog
      title={`Reset password for ${user.name}`}
      description="They are signed out on every phone and computer, and sign in again with the new password."
      icon={KeyRound}
      onClose={onClose}
    >
      <form id="password-reset" noValidate onSubmit={handleSubmit((v) => save.mutate(v.password))} className="flex flex-col gap-4">
        <ErrorBanner error={save.error} />
        <Field label="New password" hint="At least 8 characters" error={errors.password?.message}>
          <Input type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...register('password')} />
        </Field>
        <Field label="Type it again" error={errors.again?.message}>
          <Input type="password" autoComplete="new-password" aria-invalid={!!errors.again} {...register('again')} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            Reset password
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
