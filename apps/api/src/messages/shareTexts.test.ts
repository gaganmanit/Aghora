import { describe, expect, it } from 'vitest';
import { clipShare, placeholdersOf, SHARE_LIMIT, SHARE_TEXTS, shareText, type ShareKey } from './shareTexts.js';

// Pass 13, 1.7 (research D1): the share texts in English and Hindi.
describe('share texts', () => {
  it('every Hindi text has the English placeholders', () => {
    for (const [key, t] of Object.entries(SHARE_TEXTS)) {
      expect(placeholdersOf(t.hi), key).toEqual(placeholdersOf(t.en));
      expect(t.hi, key).not.toBe('');
    }
  });

  it('a Hindi wage slip has the same rupee figures', () => {
    const values = { from: '1 Dec 2026', to: '7 Dec 2026', site: 'Verma House', days: 6, ot: '2.0', wages: '₹3,250' };
    const tail = (lang: 'en' | 'hi') => shareText(lang, 'wage_paid', { setOff: '₹500', paid: '₹2,750', awaiting: '' });
    const en = shareText('en', 'wage_slip', { ...values, paid: tail('en') });
    const hi = shareText('hi', 'wage_slip', { ...values, paid: tail('hi') });
    expect(en).toBe('Wages 1 Dec 2026–7 Dec 2026 at Verma House: 6 days, OT 2.0 h, wages ₹3,250, advance set off ₹500, paid ₹2,750.');
    expect(hi).toContain('मज़दूरी');
    expect(hi.match(/₹[\d,]+/g)).toEqual(en.match(/₹[\d,]+/g));
    expect(hi).toContain('1 Dec 2026');
    expect(hi).not.toMatch(/\{\w+\}/);
  });

  it('a long Hindi text is cut under 1,000 characters with …and N more', () => {
    const head = shareText('hi', 'snag_head', { contractor: 'Fictional Ramesh', site: 'Verma House', code: 'VH', count: 60 });
    const lines = Array.from({ length: 60 }, (_, i) =>
      shareText('hi', 'snag_line', { n: i + 1, docNo: `SN-${i + 1}`, unit: 'Flat 2', location: 'रसोई', description: 'टाइल ढीली है, बदलनी है', by: '' }));
    const text = clipShare([head, ...lines].join('\n'), 'hi');
    expect(text.length).toBeLessThanOrEqual(SHARE_LIMIT);
    const last = text.split('\n').at(-1)!;
    const kept = text.split('\n').length - 2;
    expect(last).toBe(shareText('hi', 'more', { n: 60 - kept }));
    expect(last).toMatch(/^…और \d+ और$/);
    // English cuts the same way.
    expect(clipShare(['a', ...Array.from({ length: 300 }, () => 'x'.repeat(20))].join('\n'), 'en')).toMatch(/…and \d+ more$/);
  });

  it('no text uses the forbidden word', () => {
    for (const [key, t] of Object.entries(SHARE_TEXTS) as Array<[ShareKey, { en: string; hi: string }]>) {
      expect(t.en.toLowerCase(), key).not.toContain('theka');
      expect(t.hi, key).not.toContain('ठेका');
      expect(t.hi, key).not.toContain('ठेके');
    }
  });
});
