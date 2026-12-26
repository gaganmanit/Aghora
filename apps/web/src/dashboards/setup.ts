import { api } from '../api';
import { DESIGN_KEY, type DesignState } from './types';
import type { GettingStartedBody } from './GettingStarted';

/**
 * Pass 11, 4.13: the queries the classic dashboard and design 11 share, kept apart from the
 * components so the classic dashboard does not import the design (and the design not the dashboard).
 */
export const GETTING_STARTED_KEY = ['dashboard', 'getting-started'] as const;
export const gettingStartedQuery = { queryKey: GETTING_STARTED_KEY, queryFn: () => api<GettingStartedBody>('/api/dashboard/getting-started') };
export const designStateQuery = { queryKey: DESIGN_KEY, queryFn: () => api<DesignState>('/api/dashboard/design'), staleTime: 60_000 };
