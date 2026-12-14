import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Code check 14 Dec, I-4: recovery and conflict copy must be plain English a site supervisor
// understands. The wording lives in @aghora/shared (RECOVERY, CONFLICT_MESSAGES); screens
// must not carry their own engineering phrasing.
const root = join(__dirname);
const JARGON = [
  /\b(the|original|authorised|signed-in|photo|its) operator\b|\boperator (changed|does not)/i,
  /original account/i,
  /account that (opened|selected|started)/i,
  /signed-in (account|user|operator)/i,
  /could not be confirmed/i,
  /kept privately/i,
  /\b(is|are) retained\b/i,
  /no visible/i,
  /original context/i,
  /\bidentity\b/i,
  /stays? private\b/i,
  /entries stay private/i,
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !e.name.startsWith('test-') ? [p] : [];
  });
}

/** Text a person can read: quoted strings and JSX text that contain a space. */
function copy(text: string): string[] {
  const out: string[] = [];
  const noComments = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const m of noComments.matchAll(/'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\\n])*)`|>([^<>{}();=]+)</g)) {
    const s = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
    if (/\s/.test(s.trim())) out.push(s.trim());
  }
  return out;
}

describe('recovery copy on screens', () => {
  it('uses plain words', () => {
    const found: string[] = [];
    for (const file of sources(root))
      for (const s of copy(readFileSync(file, 'utf8')))
        if (JARGON.some((w) => w.test(s))) found.push(`${file.slice(root.length + 1)}: ${s.slice(0, 120)}`);
    expect(found).toEqual([]);
  });
});
