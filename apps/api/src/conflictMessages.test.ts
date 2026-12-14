import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFLICT_MESSAGES } from '@aghora/shared';
import { conflict } from './errors.js';

// Code check 14 Dec, I-4: conflict and recovery errors come from one shared, plain-English
// message map. A handler must not write its own wording for these codes.
const root = new URL('.', import.meta.url).pathname;
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'test' ? [] : sources(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [p] : [];
  });
}
const codes = Object.keys(CONFLICT_MESSAGES);

describe('conflict messages', () => {
  it('are never written inline for a shared conflict code', () => {
    const inline: string[] = [];
    for (const file of sources(root)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/new DomainError\(\s*'([A-Z_]+)'/g))
        if (codes.includes(m[1]!)) inline.push(`${file.slice(root.length)}: ${m[1]}`);
    }
    expect(inline).toEqual([]);
  });
  it('sends the shared message with a 409', () => {
    const err = conflict('DPR_CHANGED');
    expect({ code: err.code, status: err.status, message: err.message }).toEqual({
      code: 'DPR_CHANGED', status: 409, message: CONFLICT_MESSAGES.DPR_CHANGED,
    });
    expect(conflict('ATTENDANCE_ACCESS_CHANGED', 'ATTENDANCE_OPERATOR_CHANGED')).toMatchObject({
      code: 'ATTENDANCE_OPERATOR_CHANGED', message: CONFLICT_MESSAGES.ATTENDANCE_ACCESS_CHANGED,
    });
  });
});
