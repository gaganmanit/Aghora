import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

/**
 * Pass 9, 4.10: every TDS section a screen shows carries the section 393 note (the Income-tax Act
 * 2025 renumbers TDS; the CA confirms the mapping). A line that shows a section code as text must
 * sit in a component that uses `tdsSectionLabel` or `TDS_SECTION_393_NOTE`; a small helper (a
 * lower-case top-level function) answers for the components of its file that show the note.
 * Option values, type names, comparisons and setting keys are not visible text and are left out.
 */
const routes = join(__dirname, 'routes');
const SECTION = /\b194(?:C|J|I|-IA|-IC|H|T)\b/;
// TDS_2025_NOTE is the older name of the same words.
const NOTE = /tdsSectionLabel|TDS_SECTION_393_NOTE|TDS_2025_NOTE/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return e.name.endsWith('.tsx') && !e.name.endsWith('.test.tsx') ? [p] : [];
  });
}

/** The line with what is not shown to a person taken out. */
function visible(line: string): string {
  return line
    .replace(/\/\/.*$|\/\*.*?\*\/|^\s*\*.*$/g, '')
    .replace(/value=(?:"[^"]*"|\{[^}]*\})/g, '')
    .replace(/['"]tds\.[a-z_.]+['"]/g, '')
    .replace(/(?:===|!==|startsWith\(|includes\()\s*'[^']*'/g, '')
    .replace(/'[^']*'\s*\|/g, '')
    .replace(/\|\s*'[^']*'/g, '')
    .replace(/\b[a-zA-Z]+\s*:\s*'194[^']*'\s*\|/g, '');
}

/** Each top-level declaration (component or helper) of a file, with its lines. */
function blocks(lines: string[]): Array<{ from: number; to: number; helper: boolean }> {
  const starts = lines.flatMap((l, i) => (/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let)\s/.test(l) ? [i] : []));
  if (starts[0] !== 0) starts.unshift(0);
  return starts.map((from, k) => ({ from, to: (starts[k + 1] ?? lines.length) - 1, helper: /^(?:export\s+)?(?:function|const)\s+[a-z]/.test(lines[from]!) }));
}

it('every TDS section on screen carries the section 393 note', () => {
  const offenders: string[] = [];
  for (const file of sources(routes)) {
    const lines = readFileSync(file, 'utf8').split('\n');
    const fileHasNote = lines.some((l) => NOTE.test(l));
    for (const b of blocks(lines)) {
      const text = lines.slice(b.from, b.to + 1);
      if (text.some((l) => NOTE.test(l)) || (b.helper && fileHasNote)) continue;
      text.forEach((l, i) => {
        if (SECTION.test(visible(l))) offenders.push(`${relative(routes, file)}:${b.from + i + 1}: ${l.trim()}`);
      });
    }
  }
  expect(offenders).toEqual([]);
});
