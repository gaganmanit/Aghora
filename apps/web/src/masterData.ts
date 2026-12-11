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
