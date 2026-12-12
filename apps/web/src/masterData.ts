import type { TdsSection } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { Account, Party, Project } from './routes/masters/types';

/** Chart of accounts, all parties and projects: the pick lists of document forms. */
export const useAccounts = () => useQuery({ queryKey: ['accounts'], queryFn: () => api<Account[]>('/api/accounts') });
export const useParties = () => useQuery({ queryKey: ['parties', 'all'], queryFn: () => api<Party[]>('/api/parties') });
export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => api<Project[]>('/api/projects') });

export const accountLabel = (a: Pick<Account, 'code' | 'name'>) => `${a.code} ${a.name}`;
export const projectLabel = (p: Pick<Project, 'code' | 'name'>) => `${p.code} ${p.name}`;

/** Lookup by id that tolerates lists still loading. */
export function byId<T extends { id: string }>(rows: T[] | undefined): Map<string, T> {
  return new Map((rows ?? []).map((r) => [r.id, r]));
}

/** Company settings (GET /api/settings, office roles only), as a key → value map. Same cache as the Settings screen. */
export function useSettings(enabled = true) {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => api<{ key: string; value: unknown }[]>('/api/settings'),
    enabled,
    select: (rows) => new Map(rows.map((r) => [r.key, r.value])),
  });
}

/** The settings documents need, with the seeded defaults while loading. */
export interface DocSettings {
  companyName: string;
  /** Supplier address for the tax invoice; empty until entered in Settings. */
  companyAddress: string;
  companyState: string;
  companyGstin: string | null;
  gstRates: number[];
  tdsSections: Partial<Record<TdsSection, number>>;
}

export function docSettings(map: Map<string, unknown> | undefined): DocSettings {
  return {
    companyName: (map?.get('company.name') as string | undefined) ?? 'Aghora Buildcon',
    companyAddress: (map?.get('company.address') as string | undefined) ?? '',
    companyState: (map?.get('company.state_code') as string | undefined) ?? '23',
    companyGstin: (map?.get('company.gstin') as string | null | undefined) ?? null,
    gstRates: (map?.get('gst.rates') as number[] | undefined) ?? [],
    tdsSections: (map?.get('tds.sections') as Partial<Record<TdsSection, number>> | undefined) ?? {},
  };
}

/** A rate in basis points as a percentage: 1800 → "18%", 150 → "1.5%". */
export const bpsLabel = (bps: number) => `${bps / 100}%`;
