import type { OpeningSection } from '@aghora/shared';
import type { ComponentType } from 'react';
import { AssetsSection } from './AssetsSection';
import { CashBankSection } from './CashBankSection';
import { ClientStagesSection } from './ClientStagesSection';
import { JvTranchesSection } from './JvTranchesSection';
import { LedgersSection } from './LedgersSection';
import { PartnersSection } from './PartnersSection';
import { PartyDuesSection } from './PartyDuesSection';
import { SiteStockSection } from './SiteStockSection';
import type { SectionProps } from './types';

/**
 * Pass 11, 1.1: the screen of each opening section. Groups 2 and 3 add one line each for the
 * sections they register on the server (client stages, land payments, opening stock, assets).
 * A section the server has not registered is not shown.
 */
export const OPENING_SECTION_VIEWS: ReadonlyArray<{ key: OpeningSection; Component: ComponentType<SectionProps> }> = [
  { key: 'cash_bank', Component: CashBankSection },
  { key: 'party_dues', Component: PartyDuesSection },
  { key: 'partners', Component: PartnersSection },
  { key: 'ledgers', Component: LedgersSection },
  { key: 'client_stages', Component: ClientStagesSection },
  { key: 'jv_tranches', Component: JvTranchesSection },
  { key: 'site_stock', Component: SiteStockSection },
  { key: 'assets', Component: AssetsSection },
];
