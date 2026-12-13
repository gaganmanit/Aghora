import { useEffect, useRef } from 'react';
import { useVoucherEdit } from './VoucherEdit';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FieldErrors, FieldValues, Resolver } from 'react-hook-form';
import { api } from '../../api';
import type { VoucherPayload } from './lines';
import { VOUCHER_LISTS_KEY, voucherKey, type VoucherDetail } from './types';

/** Creates a draft (POST) or replaces a draft's fields and lines (PATCH). */
export function useSaveVoucher(existing: VoucherDetail | undefined, onSaved: (v: VoucherDetail) => void, draft?: VoucherPayload) {
  const qc = useQueryClient();
  const edit = useVoucherEdit(),
    guard = useRef(false);
  useEffect(() => {
    if (draft) edit?.capture(draft);
  });
  const mutation = useMutation({
    mutationFn: async (p: VoucherPayload) => {
      if (!existing) return api<VoucherDetail>('/api/vouchers', { method: 'POST', body: p });
      const headers = await edit?.beforeSave();
      const { type: _type, ...patch } = p;
      return api<VoucherDetail>(`/api/vouchers/${existing.id}`, { method: 'PATCH', headers, body: patch });
    },
    onError: (e) => {
      if (existing) edit?.failed(e);
    },
    onSettled: () => {
      guard.current = false;
    },
    onSuccess: async (saved) => {
      qc.setQueryData(voucherKey(saved.id), saved);
      await qc.invalidateQueries({ queryKey: VOUCHER_LISTS_KEY });
      onSaved(saved);
    },
  });
  return {
    ...mutation,
    // Edits show the failure once, beside the recovery action. New vouchers still use the form banner.
    error: existing && edit ? null : mutation.error,
    blocked: !!existing && !!edit?.blocked,
    hidden: !!existing && !!edit?.hidden,
    mutate: (p: VoucherPayload) => {
      if (existing && (edit?.blocked || guard.current)) return;
      if (existing) guard.current = true;
      mutation.mutate(p);
    },
  };
}

/** A react-hook-form resolver from a function returning `{ field: message }` (nested paths allowed via the object). */
export function resolverFrom<T extends FieldValues>(validate: (v: T) => FieldErrors<T>): Resolver<T> {
  return async (values) => {
    const errors = validate(values);
    return Object.keys(errors).length === 0 ? { values, errors: {} } : { values: {}, errors };
  };
}

export const fieldError = (message: string) => ({ type: 'validate', message });

/** Message for a MoneyInput value that must be a positive amount, or null. */
export function amountError(paise: number | null): string | null {
  if (paise == null) return 'Enter the amount';
  if (Number.isNaN(paise)) return 'Enter a valid amount';
  if (paise <= 0) return 'Amount must be above zero';
  return null;
}

/** Common checks of date and narration. */
export function headerErrors(v: { date: string; narration: string }): Record<string, { type: string; message: string }> {
  const e: Record<string, { type: string; message: string }> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date)) e.date = fieldError('Choose a date');
  const n = v.narration.trim();
  if (!n) e.narration = fieldError('Enter a narration');
  else if (n.length > 500) e.narration = fieldError('Keep the narration under 500 characters');
  return e;
}
