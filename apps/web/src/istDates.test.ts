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

/** A timestamp field: ends in `At` (createdAt, closedAt, issuedAt, importedAt …), or is named `at`. */
const UTC_SLICE = /\b\w*At\??\.slice\(0,\s*10\)/;
const FORMAT_AT = /\bformatDate\(\s*[\w.?!]*At\s*\)/;
/** Re-review M-7: `(x.recordedAt ?? x.createdAt).slice(0, 10)`, a bracketed timestamp sliced to its UTC day. */
const BRACKETED_SLICE = /\b\w*At\s*\)\??\.slice\(0,\s*10\)/;
/** Re-review M-7: a timestamp in a field named `at`: `formatDate(v.at)`, `s.at.slice(0, 10)`. */
const FORMAT_DOT_AT = /\bformatDate\(\s*[\w.?!]*\.at\s*\)/;
const DOT_AT_SLICE = /\.at\??\.slice\(0,\s*10\)/;
const SHAPES = [UTC_SLICE, FORMAT_AT, BRACKETED_SLICE, FORMAT_DOT_AT, DOT_AT_SLICE];

export function utcDays(src: string): number[] {
  return src.split('\n').flatMap((l, i) => (SHAPES.some((re) => re.test(l)) ? [i + 1] : []));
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
  // Re-review M-7: the four screens the guard missed.
  expect(utcDays('{formatDate((x.recordedAt ?? x.createdAt).slice(0, 10))}')).toEqual([1]);
  expect(utcDays('<span>· {formatDate(s.at)}</span>')).toEqual([1]);
  expect(utcDays('{v.uploadedByName} · {formatDate(v.at)} · {fileSize(v.size)}')).toEqual([1]);
  expect(utcDays('const day = s.at.slice(0, 10);')).toEqual([1]);
  expect(utcDays('formatIstDate(x.recordedAt ?? x.createdAt)\nformatIstDate(v.at)\nformatDate(x.date)')).toEqual([]);
});
