import { can } from '@aghora/shared';
import { describe, expect, it } from 'vitest';
import { helpFor, mayOpen, PAGE_HELP, WORDS } from './help';
import { DASHBOARD_ITEM, NAV_ITEMS, navItemFor, visibleNav } from './nav';

// Pass 11, 4.12 (research AN3): a line of help on each screen, and a word list.
const sentences = (s: string) => s.split(/(?<=[.?!])\s+/).filter(Boolean).length;

describe('page help', () => {
  it('every supervisor screen has help with a next step he can open', () => {
    for (const item of [DASHBOARD_ITEM, ...visibleNav('supervisor')]) {
      const help = PAGE_HELP[item.path];
      expect(help, item.path).toBeTruthy();
      expect(help!.next, item.path).toBeTruthy();
      expect(mayOpen('supervisor', help!.next!), `${item.path} → ${help!.next!.to}`).toBe(true);
      expect(navItemFor(help!.next!.to)?.allowed('supervisor') ?? help!.next!.to === '/', help!.next!.to).toBe(true);
      if (help!.next!.permission) expect(can('supervisor', help!.next!.permission)).toBe(true);
    }
  });

  it('every screen in the menu has help of two sentences at most, with before and after named', () => {
    for (const item of [DASHBOARD_ITEM, ...NAV_ITEMS]) {
      const help = PAGE_HELP[item.path];
      expect(help, item.path).toBeTruthy();
      expect(sentences(help!.what), item.path).toBeLessThanOrEqual(2);
      if (help!.before) expect(help!.before, item.path).toMatch(/^Before: /);
      if (help!.after) expect(help!.after, item.path).toMatch(/^After: /);
    }
  });

  it('a page inside a section gets its section help', () => {
    expect(helpFor('/vouchers/123')).toBe(PAGE_HELP['/vouchers']);
    expect(helpFor('/')).toBe(PAGE_HELP['/']);
    expect(helpFor('/account')).toBeUndefined();
  });

  it('the next step is hidden from a role that may not open it', () => {
    expect(mayOpen('accountant', { label: 'Write today’s report', to: '/dpr/new', permission: 'dpr.create' })).toBe(false);
    expect(mayOpen('owner', { label: 'Audit log', to: '/audit' })).toBe(true);
    expect(mayOpen('manager', { label: 'Audit log', to: '/audit' })).toBe(false);
  });
});

describe('word list', () => {
  const NEEDED = [
    'Indent', 'Delivery (GRN)', 'Measurement book (MB)', 'RA bill', 'Site imprest', 'Kharchi', 'Retention', 'Daily report (DPR)', 'TDS',
    'Input tax credit', 'Work order', 'Civil labour contract', 'Contra voucher', 'Opening balances',
  ];
  it('every word has a plain meaning', () => {
    expect(WORDS.map((w) => w.word)).toEqual(expect.arrayContaining(NEEDED));
    for (const w of WORDS) {
      expect(w.meaning.length, w.word).toBeGreaterThan(20);
      expect(sentences(w.meaning), w.word).toBeLessThanOrEqual(3);
      // Plain words: no advice on what to claim or pay, and never the old word for a labour contract.
      expect(w.meaning, w.word).not.toMatch(/you should|you must claim|theka/i);
    }
    expect(new Set(WORDS.map((w) => w.word)).size).toBe(WORDS.length);
  });
});
