import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

// Pass 9, 4.10: WhatsApp links are built only in components/share.ts (wa.me, owner ruling 1).
const root = join(__dirname);
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !e.name.startsWith('test-') ? [p] : [];
  });
}

it('only share.ts builds a wa.me link or a WhatsApp number', () => {
  const offenders = sources(root)
    .filter((f) => !f.endsWith(join('components', 'share.ts')))
    .filter((f) => /https:\/\/wa\.me\/|function waNumber/.test(readFileSync(f, 'utf8')))
    .map((f) => relative(root, f));
  expect(offenders).toEqual([]);
});
