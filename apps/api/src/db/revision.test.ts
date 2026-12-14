import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ifMatchRevision, revisionChanged } from './revision.js';

// Code check 14 Dec, I-4 and M-7: one helper bumps, reads and compares saved versions.
const root = new URL('..', import.meta.url).pathname;
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'migrations' ? [] : sources(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [p] : [];
  });
}

describe('saved version helpers', () => {
  it('read a quoted If-Match instant, with or without an offset', () => {
    expect(ifMatchRevision.parse('"2026-12-14T10:00:00.000Z"')).toBe('2026-12-14T10:00:00.000Z');
    expect(ifMatchRevision.parse('"2026-12-14T15:30:00.000+05:30"')).toBe('2026-12-14T15:30:00.000+05:30');
    for (const bad of ['2026-12-14T10:00:00.000Z', '"not-a-time"', '*', 'W/"2026-12-14T10:00:00.000Z"', '"' + 'x'.repeat(130) + '"'])
      expect(ifMatchRevision.safeParse(bad).success, bad).toBe(false);
  });
  it('compare instants, and treat a missing version as unchanged', () => {
    const saved = new Date('2026-12-14T10:00:00.000Z');
    expect(revisionChanged('2026-12-14T15:30:00.000+05:30', saved)).toBe(false);
    expect(revisionChanged('2026-12-14T10:00:00.001Z', saved)).toBe(true);
    expect(revisionChanged(undefined, saved)).toBe(false);
  });
  it('are the only place that bumps or compares a saved version', () => {
    const inline: string[] = [];
    for (const file of sources(root)) {
      if (file.endsWith('db/revision.ts')) continue;
      const text = readFileSync(file, 'utf8');
      const rel = file.slice(root.length);
      if (text.includes("interval '1 millisecond'")) inline.push(rel + ': bumps a version inline');
      if (/const next\w*Revision\s*=/.test(text)) inline.push(rel + ': per-table next*Revision helper');
      if (/Date\.parse\([^)]*\) !== [\w.!]+\.getTime\(\)/.test(text)) inline.push(rel + ': compares a version inline');
      if (/regex\(\/\^"\[\^"\]\+"\$\//.test(text)) inline.push(rel + ': parses If-Match inline');
    }
    expect(inline).toEqual([]);
  });
});
