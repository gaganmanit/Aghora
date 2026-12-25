import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TDS_LIMIT_BELOW_NOTE, TDS_SECTION_393_NOTE } from '@aghora/shared';
import { TdsLimitNote } from './routes/contracts/TdsLimitNote';

/**
 * Pass 9, 4.10: every TDS section a screen shows carries the section 393 note (the Income-tax Act
 * 2025 renumbers TDS; the CA confirms the mapping). A line that shows a section code as text must
 * sit in a component that uses `tdsSectionLabel` or `TDS_SECTION_393_NOTE`; a small helper (a
 * lower-case top-level function) answers for the components of its file that show the note.
 * Option values, type names, comparisons and setting keys are not visible text and are left out.
 *
 * Review M-6: all of apps/web/src is scanned; comments never count as the note; any 192 to 195
 * section code is caught; and a section rendered from data (`{x.tdsSection}`, `{x.section}`) must
 * go through `tdsSectionLabel(…)` (or a helper of the same file that does) on the same line.
 */
const root = __dirname;
const SECTION = /\b19[2-5][A-Z-]*\b/;
// TDS_2025_NOTE is the older name of the same words.
const NOTE = /tdsSectionLabel|TDS_SECTION_393_NOTE|TDS_2025_NOTE/;
/** A section read from data and put on screen as is. */
const RAW_SECTION = /\b(?:tdsSection|section)\s*\}/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'mocks' ? [] : sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !/^test-|\.d\.ts$/.test(e.name) ? [p] : [];
  });
}

/** The file with every comment blanked out, line numbers kept (a comment is never the note). */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    out += c;
    i++;
  }
  // JSX comments leave empty braces behind: harmless.
  return out;
}

/** The line with what is not shown to a person taken out. */
function visible(line: string): string {
  return line
    .replace(/value=(?:"[^"]*"|\{[^}]*\})/g, '')
    .replace(/['"]tds\.[a-z_.]+['"]/g, '')
    .replace(/(?:===|!==|startsWith\(|includes\()\s*'[^']*'/g, '')
    .replace(/'[^']*'\s*\|/g, '')
    .replace(/\|\s*'[^']*'/g, '')
    .replace(/\b[a-zA-Z]+\s*:\s*'19[2-5][^']*'\s*\|/g, '')
    // Numbers and keys that only look like a section: sizes, ids, record keys.
    .replace(/\[\s*'19[2-5][^']*'\s*\]/g, '')
    // A bare number in code (a PDF coordinate, a size) is not a section: `= 194;`, `(194,`.
    .replace(/(?<![\w'"`-])19[2-5](?=\s*[;,)\]])/g, '');
}

/** Each top-level declaration (component or helper) of a file, with its lines. */
function blocks(lines: string[]): Array<{ from: number; to: number; helper: boolean }> {
  const starts = lines.flatMap((l, i) => (/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|const|let)\s/.test(l) ? [i] : []));
  if (starts[0] !== 0) starts.unshift(0);
  return starts.map((from, k) => ({ from, to: (starts[k + 1] ?? lines.length) - 1, helper: /^(?:export\s+)?(?:function|const)\s+[a-z]/.test(lines[from]!) }));
}

/** Helpers of a file that put a section through `tdsSectionLabel` (e.g. `sectionName`). */
function labelHelpers(lines: string[]): RegExp | null {
  const names = lines.flatMap((l) => {
    const m = /^(?:export\s+)?(?:function|const)\s+([a-z]\w*)/.exec(l);
    return m ? [m[1]!] : [];
  });
  const text = lines.join('\n');
  const own = names.filter((n) => new RegExp(`(?:function|const)\\s+${n}\\b[^\\n]*(?:\\n(?![^\\n]*^(?:export\\s+)?(?:function|const)\\s)[^\\n]*){0,6}tdsSectionLabel`, 'm').test(text));
  return own.length ? new RegExp(`\\b(?:${own.join('|')})\\(`) : null;
}

function offendersIn(file: string, src: string): string[] {
  const lines = stripComments(src).split('\n');
  const out: string[] = [];
  const fileHasNote = lines.some((l) => NOTE.test(l));
  const helpers = labelHelpers(lines);
  const at = (i: number, l: string) => `${relative(root, file)}:${i + 1}: ${l.trim()}`;
  const coveredLine = new Set<number>();
  for (const b of blocks(lines)) {
    const text = lines.slice(b.from, b.to + 1);
    const covered = text.some((l) => NOTE.test(l)) || (b.helper && fileHasNote);
    text.forEach((l, k) => {
      if (covered) coveredLine.add(b.from + k);
      else if (SECTION.test(visible(l))) out.push(at(b.from + k, l));
    });
  }
  lines.forEach((l, i) => {
    if (!RAW_SECTION.test(l)) return;
    // The component (or a helper of a file) that shows the note may show the section beside it.
    if (coveredLine.has(i)) return;
    // On screen: a template interpolation, or a JSX expression that is not an attribute.
    const shown = /\$\{[^}]*\b(?:tdsSection|section)\s*\}/.test(l) || /(?:^|[>\s])\{[\w.?!]*\b(?:tdsSection|section)\s*\}/.test(l);
    if (!shown || /^\s*key[:=]/.test(l)) return;
    // `{tdsSectionLabel(x.section)}`, or a helper of this file that uses it, is fine.
    if (/tdsSectionLabel\([^)]*\b(?:tdsSection|section)\s*\)/.test(l) || (helpers && helpers.test(l))) return;
    out.push(at(i, l));
  });
  return out;
}

it('every TDS section on screen carries the section 393 note', () => {
  const offenders = sources(root).flatMap((file) => offendersIn(file, readFileSync(file, 'utf8')));
  expect(offenders).toEqual([]);
});

it('the guard is not fooled (review M-6)', () => {
  const f = join(root, 'x.tsx');
  // A comment naming the helper is not the note.
  expect(offendersIn(f, 'export function A() {\n  // tdsSectionLabel\n  return <p>TDS 194C</p>;\n}\n')).toHaveLength(1);
  // Codes beyond the old list.
  for (const code of ['194Q', '194A', '194IA', '192', '195']) expect(offendersIn(f, `export function A() {\n  return <p>Section ${code}</p>;\n}\n`), code).toHaveLength(1);
  // A section from data, as is, and through the label helper.
  expect(offendersIn(f, 'export function A({ bill }) {\n  return <p>TDS {bill.tdsSection} @ 1%</p>;\n}\n')).toHaveLength(1);
  expect(offendersIn(f, 'export function A({ d }) {\n  return <p>{`TDS ${d.section}`}</p>;\n}\n')).toHaveLength(1);
  expect(offendersIn(f, "import { tdsSectionLabel } from '@aghora/shared';\nexport function A({ bill }) {\n  return <p>TDS {tdsSectionLabel(bill.tdsSection)}</p>;\n}\n")).toEqual([]);
});

it("the RA bill's note carries the section 393 label (Pass 12, 4.5)", () => {
  const html = renderToStaticMarkup(createElement(TdsLimitNote, { note: TDS_LIMIT_BELOW_NOTE, section: '194C-IND' }));
  expect(html).toContain(TDS_LIMIT_BELOW_NOTE);
  expect(html).toContain(TDS_SECTION_393_NOTE);
  expect(html).toContain('CA to confirm.');
  // No note, or no section: nothing shown.
  expect(renderToStaticMarkup(createElement(TdsLimitNote, { note: null, section: '194C-IND' }))).toBe('');
  // Both RA bill screens show it.
  for (const f of ['routes/contracts/RaBillForm.tsx', 'routes/contracts/RaBillDetailPage.tsx']) expect(readFileSync(join(root, f), 'utf8')).toContain('<TdsLimitNote');
});
