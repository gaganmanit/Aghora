import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

/**
 * Review M-7: a timestamp (`createdAt`, `closedAt`, …) is shown as the day in India, never the UTC
 * day. `x.createdAt.slice(0, 10)` and `formatDate(x.createdAt)` give the UTC day for anything done
 * before 05:30 IST: use `formatIstDate(x.createdAt)` or `istDateOf(x.createdAt)` (one shared helper,
 * components/ui/format.tsx).
 */
const root = __dirname;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'mocks' ? [] : sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !/^test-|\.d\.ts$/.test(e.name) ? [p] : [];
  });
}

/** A timestamp field: ends in `At` (createdAt, closedAt, issuedAt, importedAt …). */
const UTC_SLICE = /\b\w*At\??\.slice\(0,\s*10\)/;
const FORMAT_AT = /\bformatDate\(\s*[\w.?!]*At\s*\)/;

export function utcDays(src: string): number[] {
  return src.split('\n').flatMap((l, i) => (UTC_SLICE.test(l) || FORMAT_AT.test(l) ? [i + 1] : []));
}

it('no screen shows a timestamp as its UTC day', () => {
  const offenders = sources(root).flatMap((file) => {
    const src = readFileSync(file, 'utf8');
    return utcDays(src).map((n) => `${relative(root, file)}:${n}: ${src.split('\n')[n - 1]!.trim()}`);
  });
  expect(offenders).toEqual([]);
});

it('the guard catches both shapes', () => {
  expect(utcDays('formatDate(x.createdAt.slice(0, 10))')).toEqual([1]);
  expect(utcDays('formatDate(wo.closedAt?.slice(0, 10))')).toEqual([1]);
  expect(utcDays('a\n{formatDate(s.importedAt)}')).toEqual([2]);
  expect(utcDays('formatIstDate(x.createdAt)\nformatDate(x.dueDate)')).toEqual([]);
});
