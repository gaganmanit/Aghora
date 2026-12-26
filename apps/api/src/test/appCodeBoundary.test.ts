import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Pass 12 review M-8: test helpers live under src/test and nothing the app runs reaches them, so
 * vitest never ships and no helper's journal writes sit beside product code. Only posting.ts writes
 * journals.
 */
const SRC = join(import.meta.dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'migrations' ? [] : files(path);
    return /\.ts$/.test(name) ? [path] : [];
  });
}

const app = files(SRC)
  .map((path) => relative(SRC, path))
  .filter((p) => !p.startsWith('test/') && !/\.test\.ts$/.test(p) && p !== 'vitest.config.ts');

describe('what the app ships (review M-8)', () => {
  it('no app file imports vitest or a test helper', () => {
    const bad = app.filter((p) => {
      const text = readFileSync(join(SRC, p), 'utf8');
      return /from ['"]vitest['"]/.test(text) || /from ['"](\.\.?\/)+test\//.test(text) || /import\(['"](\.\.?\/)+test\//.test(text);
    });
    expect(bad).toEqual([]);
  });

  it('no file outside src/test is a fixture', () => {
    expect(app.filter((p) => /fixture/i.test(p) && !/\.test\.ts$/.test(p))).toEqual([]);
  });

  it('only posting.ts inserts journal entries and lines', () => {
    const writers = app.filter((p) => /insert\((journalEntries|journalLines)\)|insert into journal_(entries|lines)/.test(readFileSync(join(SRC, p), 'utf8')));
    expect(writers).toEqual(['accounting/posting.ts']);
  });
});
