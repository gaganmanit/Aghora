import { DESIGN_ROLES, type Role } from '@aghora/shared';
import type { ComponentType } from 'react';
import { ClassicDashboard } from '../routes/dashboard';
import { Pass01Dashboard } from './Pass01Dashboard';
import { SalesFollowUp } from './SalesFollowUp';
import { SupplierReview } from './SupplierReview';
import { SiteQuality } from './SiteQuality';
import { ProjectPerformance } from './ProjectPerformance';
import { SiteDay } from './SiteDay';
import { MonthClose } from './MonthClose';
import { Collections } from './Collections';
import { HandoverReadiness } from './HandoverReadiness';
import { GettingStarted } from './GettingStarted';
import { WorksJobs } from './WorksJobs';

/**
 * Every dashboard design the app can show. Each pass may add one; none is ever removed, so
 * the owner can switch between them in Settings and judge them side by side. A design's id
 * is what the API stores (per user, and as the company default), so ids never change.
 */
export interface DashboardDesign {
  id: string;
  name: string;
  /** The build pass that added it (0 = the original dashboard). */
  pass: number;
  description: string;
  /** What is on it, in a few short lines for the picker card. */
  highlights: string[];
  /** The research the design was built from, relative to the repository root. */
  sources: string | null;
  /** A visual preview of the design (served from /public). */
  thumbnail: string;
  /** Pass 9, 4.8: the roles the design serves; the API checks the same list (DESIGN_ROLES). */
  roles: readonly Role[];
  component: ComponentType;
}

export const DESIGNS: readonly DashboardDesign[] = [
  {
    id: 'classic',
    name: 'Classic',
    pass: 0,
    description: 'The original dashboard: money position, work waiting for you, recent postings and project costs.',
    highlights: ['Cash, receivables, payables', 'Approvals and recent activity', 'Project cost against billing'],
    sources: null,
    thumbnail: '/dashboard-designs/classic.jpg',
    roles: DESIGN_ROLES['classic']!,
    component: ClassicDashboard,
  },
  {
    id: 'procurement-control',
    name: 'Procurement control',
    pass: 1,
    description:
      'Built from ten procurement dashboards (Zoho, Oracle, Infor, Dynamics 365, Odoo, Procore): what is late first, then the indent-to-delivery pipeline, vendors and site stock.',
    highlights: ['Attention required, linked to filtered lists', 'Pipeline from indent to goods received', 'Vendor on-time and in-full, top 5 of N', 'Deliveries due and overdue, site stock, payables ageing'],
    sources: 'docs/research/dashboards/pass-01.md',
    thumbnail: '/dashboard-designs/procurement-control.jpg',
    roles: DESIGN_ROLES['procurement-control']!,
    component: Pass01Dashboard,
  },
  {
    id: 'project-performance', name: 'Project performance', pass: 2,
    description: 'Project-to-date spend, posted billing, budget differences and agreements awaiting execution, with project and reporting-date filters.',
    highlights: ['Budget overruns and missing budgets', 'Project costs, billing and cost-head detail', 'Signed agreement follow-up and linked source records'],
    sources: 'docs/research/dashboards/pass-02.md',
    thumbnail: '/dashboard-designs/project-performance.svg',
    roles: DESIGN_ROLES['project-performance']!,
    component: ProjectPerformance,
  },
  {
    id: 'sales-follow-up', name: 'Sales follow-up', pass: 3,
    description: 'Overdue calls and visits, today’s tasks, lead stages and company sales figures.',
    highlights: ['Personal and team follow-ups', 'Lead counts and win rate', 'Open quotes, accepted prices, bookings and receivables'],
    sources: 'docs/research/dashboards/pass-03.md',
    thumbnail: '/dashboard-designs/sales-follow-up.svg',
    roles: DESIGN_ROLES['sales-follow-up']!,
    component: SalesFollowUp,
  },
  {
    id: 'site-quality-handover', name: 'Site quality and handover', pass: 4,
    description: 'See the work still open at each project and which inspections, repairs and handovers need review.',
    highlights: ['Overdue and upcoming work', 'Critical issues and undated items', 'Source records and repair reviews'],
    sources: 'docs/research/dashboards/pass-04.md',
    thumbnail: '/dashboard-designs/site-quality-handover.svg',
    roles: DESIGN_ROLES['site-quality-handover']!,
    component: SiteQuality,
  },
  {
    id: 'supplier-review', name: 'Supplier review', pass: 5,
    description: 'Review estimated supplier balances by project and due date. Available to staff with report access.',
    highlights: ['Overdue, due today and upcoming bills', 'Supplier and project filters', 'Open amounts linked to original purchase bills'],
    sources: 'docs/research/dashboards/pass-05.md',
    thumbnail: '/dashboard-designs/supplier-review.svg',
    roles: DESIGN_ROLES['supplier-review']!,
    component: SupplierReview,
  },
  {
    id: 'site-day', name: 'Site day', pass: 7,
    description: 'Did each active site report today, who was there, and what stopped work. No money is shown.',
    highlights: ['Sites reported, people recorded, open blockers', 'Each site: report, direct labour, contractors, last 7 days', 'Blockers, material checks and reports to review'],
    sources: 'docs/research/dashboards/pass-07.md',
    thumbnail: '/dashboard-designs/site-day.svg',
    roles: DESIGN_ROLES['site-day']!,
    component: SiteDay,
  },
  {
    id: 'month-close', name: 'Month close', pass: 8,
    description: 'Can last month be locked, what is still open, and which tax dates are next. For the office; owner and accountant lock.',
    highlights: ['Checks from the books: documents, attendance, bank, GSTR-2B, retention', 'TDS, GSTR-1 and GSTR-3B dates; filed only from a filing record', 'Lock the month, with the open documents listed first'],
    sources: 'docs/research/dashboards/pass-08.md',
    thumbnail: '/dashboard-designs/month-close.svg',
    roles: DESIGN_ROLES['month-close']!,
    component: MonthClose,
  },
  {
    id: 'collections', name: 'Collections', pass: 9,
    description: 'What buyers owe and from whom, what came in, which finished stages have no demand yet, and whether each RERA account holds its 70%. For the office; owner and accountant raise demands.',
    highlights: ['Overdue demands with Remind on WhatsApp and Call', 'Done on site, not demanded; demands not yet posted', 'Collected by month; units, money and RERA by project'],
    sources: 'docs/research/dashboards/pass-09.md',
    thumbnail: '/dashboard-designs/collections.svg',
    roles: DESIGN_ROLES['collections']!,
    component: Collections,
  },
  {
    id: 'handover-readiness', name: 'Handover readiness', pass: 10,
    description: 'What still stands between each house and the keys, who must act, and what stays open after handover. Every state from the books: Done, Open or Cannot check. For the office.',
    highlights: ['Eight gates per house: site work, snags, client money, contractors, site cleared, papers, handover, after', 'Do first: overdue snags, tickets and hires', 'Defect period days left; TDS, advance tax and year-end dates ahead'],
    sources: 'docs/research/dashboards/pass-10.md',
    thumbnail: '/dashboard-designs/handover-readiness.svg',
    roles: DESIGN_ROLES['handover-readiness']!,
    component: HandoverReadiness,
  },
  {
    id: 'getting-started', name: 'Getting started', pass: 11,
    description: 'What must be done before the first project runs here, what is next, and who does it. Every step read from the records: Done, To do, Waiting or Cannot check. For every role; a supervisor sees his first day.',
    highlights: ['Next step, with who does it', 'Firm, books, people, lists (with our trade rates), first project, backup', 'Owner marks optional steps not needed, with a reason'],
    sources: 'docs/research/dashboards/pass-11.md',
    thumbnail: '/dashboard-designs/getting-started.svg',
    roles: DESIGN_ROLES['getting-started']!,
    component: GettingStarted,
  },
  {
    id: 'works-jobs', name: 'Works jobs', pass: 12,
    description: 'Each small trade job: quoted, measured, billed and received, what labour is owed, the margin against our cost rate, and the next thing to do. Every figure from the records, or Cannot check. A supervisor sees his jobs by quantity, with no money.',
    highlights: ['Running, To bill, To collect and To pay labour', 'Per job: Measured % and Billed %, never 0% before a measurement', 'Next: Assign a supervisor, Measure, Bill, Collect, Pay labour, Final account or Close'],
    sources: 'docs/research/dashboards/pass-12.md',
    thumbnail: '/dashboard-designs/works-jobs.svg',
    roles: DESIGN_ROLES['works-jobs']!,
    component: WorksJobs,
  },
];

export const DEFAULT_DESIGN = 'classic';

/** Whether the design serves this role. */
export const designServes = (d: DashboardDesign, role: Role | undefined) => !role || d.roles.includes(role);

/** The designs a role may pick (the owner: all of them). */
export const designsFor = (role: Role | undefined) => DESIGNS.filter((d) => designServes(d, role));

/** The design with this id, or Classic when the id is unknown (e.g. a design from a newer build). */
export function designById(id: string | null | undefined): DashboardDesign {
  return DESIGNS.find((d) => d.id === id) ?? DESIGNS.find((d) => d.id === DEFAULT_DESIGN)!;
}

/** Pass 9, 4.8: the design to show this role: the one asked for if the role may use it, else Classic. */
export function designForRole(id: string | null | undefined, role: Role | undefined): DashboardDesign {
  const d = designById(id);
  return designServes(d, role) ? d : designById(DEFAULT_DESIGN);
}
