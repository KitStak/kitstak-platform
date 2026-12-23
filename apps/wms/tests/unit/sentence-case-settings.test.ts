/**
 * UX-03: the labels inside the WMS settings screens are written in sentence case, by the same rule
 * as the navigation (sentence-case.test.ts).
 *
 * The labels are written inline, so this reads the source: every page under a `settings` route,
 * every feature component those pages render, and the definition files those components take
 * their fields from. Shared building blocks (ui, layout, grid, shared) have no settings copy of
 * their own and are left out.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEEPS_CAPITALS, titleCaseWords } from './sentence-case-rule';

const SRC = path.resolve(import.meta.dirname, '../../src');

/** Short forms, units and product names the settings screens use, on top of the navigation's. */
const SETTINGS_KEEPS_CAPITALS: ReadonlySet<string> = new Set([
  ...KEEPS_CAPITALS,
  'AI',
  'AM',
  'API',
  'CSV',
  'ID',
  'KitStak',
  'LPs',
  'PDF',
  'PM',
  'SSO',
  'UCC',
  'URI',
  'URL',
  'ZIP',
  '(RMA)',
  // The sample order code of the printout designer.
  '(SO010412)',
  // The label printer language "ZPL II (Zebra)".
  'II',
  '(Zebra)',
]);

/** A component or definition file whose copy belongs to the screen that imports it. */
function carriesSettingsCopy(file: string): boolean {
  const rel = path.relative(SRC, file).split(path.sep).join('/');
  if (rel.startsWith('lib/grid-defs/')) return true;
  return rel.startsWith('components/') && !/^components\/(ui|layout|grid|shared)\//.test(rel);
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
  );
}

function resolveImport(from: string, specifier: string): string | null {
  const base = specifier.startsWith('@/')
    ? path.join(SRC, specifier.slice(2))
    : specifier.startsWith('.')
      ? path.resolve(path.dirname(from), specifier)
      : null;
  if (!base) return null;
  const candidates = [`${base}.tsx`, `${base}.ts`, path.join(base, 'index.tsx'), path.join(base, 'index.ts')];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/** The settings pages and everything of theirs that carries copy, followed through the imports. */
function settingsFiles(): string[] {
  const pages = walk(path.join(SRC, 'app')).filter(
    (file) => file.split(path.sep).includes('settings') && file.endsWith('.tsx'),
  );
  const seen = new Set(pages);
  const queue = [...pages];
  while (queue.length > 0) {
    const file = queue.pop()!;
    for (const match of readFileSync(file, 'utf8').matchAll(/from\s+'([^']+)'/g)) {
      const target = resolveImport(file, match[1]!);
      if (!target || seen.has(target) || !carriesSettingsCopy(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return [...seen].sort();
}

/**
 * A property or prop that names something on screen: `label`, `title`, `heading`, `header`,
 * `legend`, `noun`, `aria-label` and anything ending in `Label` or `Title`.
 */
const LABEL_KEY = String.raw`(?:aria-label|\b(?:label|title|heading|header|legend|noun|[A-Za-z]+Label|[A-Za-z]+Title))`;
const SINGLE = String.raw`'((?:[^'\\\n]|\\.)*)'`;
const DOUBLE = String.raw`"([^"\n]*)"`;
const TEMPLATE = '`([^`\\n]*)`';
/** `label="Text"`, `label: 'Text'`, `label={'Text'}` and `label={`Text ${x}`}`. */
const LABEL_VALUE = new RegExp(`${LABEL_KEY}(?:=|:\\s*)\\{?(?:${DOUBLE}|${SINGLE}|${TEMPLATE})`, 'g');
/** `label={on ? 'One' : 'Other'}`: both sides of a choice. */
const LABEL_CHOICE = new RegExp(
  `${LABEL_KEY}(?:=\\{|:\\s*)[^\\n{}]*?\\?\\s*${SINGLE}\\s*:\\s*${SINGLE}`,
  'g',
);
/** The plain text of a label, table heading, legend or section heading element. */
const LABEL_ELEMENT = /<(?:label|Label|legend|th|h[1-6])\b[^>]*>\s*([^<>{}]+?)\s*</g;

/** Every label written in a piece of source. A value filled in at run time reads as a gap. */
function labelsIn(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(LABEL_VALUE)) {
    const text = match[1] ?? match[2] ?? match[3]?.replace(/\$\{[^}]*\}/g, ' ');
    if (text !== undefined) found.push(text);
  }
  for (const match of source.matchAll(LABEL_CHOICE)) found.push(match[1]!, match[2]!);
  for (const match of source.matchAll(LABEL_ELEMENT)) found.push(match[1]!);
  return found.map((text) => text.trim()).filter((text) => text.length > 0);
}

/** A label of more than one sentence starts each of them with a capital. */
function brokenWords(label: string): string[] {
  return label
    .split(/[.?!:]\s+/)
    .flatMap((sentence) => titleCaseWords(sentence.trim(), SETTINGS_KEEPS_CAPITALS));
}

const files = settingsFiles();
const labels = files.flatMap((file) =>
  labelsIn(readFileSync(file, 'utf8')).map((label) => ({ file: path.relative(SRC, file), label })),
);

describe('sentence case in the settings screens', () => {
  it('reads the settings pages, their components and their definitions', () => {
    const rel = files.map((file) => path.relative(SRC, file).split(path.sep).join('/'));
    expect(rel.filter((file) => file.startsWith('app/')).length).toBeGreaterThan(20);
    expect(rel).toContain('components/admin/company/company-page.tsx');
    expect(rel).toContain('components/admin/data-setup/lookup-page.tsx');
    expect(rel).toContain('components/facility/warehouses/warehouse-drawer.tsx');
    expect(rel).toContain('lib/grid-defs/admin/lookups.ts');
    expect(rel).toContain('lib/grid-defs/admin/custom-fields.ts');
    expect(rel.some((file) => file.startsWith('components/ui/'))).toBe(false);
    expect(labels.length).toBeGreaterThan(1000);
  });

  it('finds a label in each way one is written', () => {
    const source = [
      '<TextField name="code" label="Warehouse Code" />',
      "const field = { key: 'zip', label: 'Zip Code' };",
      '<Drawer title={`${noun} Change Log`} cancelLabel=\'Go Back\' aria-label="Close Drawer" />',
      "<SelectField label={country === 'CA' ? 'Province Name' : 'State Name'} />",
      '<th className="px-2">Created Date</th>',
      '<h3>Session Rules</h3>',
      "const def = { noun: 'Pack Type', description: 'Not A Label' };",
    ].join('\n');
    expect(labelsIn(source)).toEqual([
      'Warehouse Code',
      'Zip Code',
      'Change Log',
      'Go Back',
      'Close Drawer',
      'Pack Type',
      'Province Name',
      'State Name',
      'Created Date',
      'Session Rules',
    ]);
  });

  it('holds for every label, section title and heading of the settings screens', () => {
    const broken = labels
      .filter(({ label }) => brokenWords(label).length > 0)
      .map(({ file, label }) => `${file}: ${label}`);
    expect(broken).toEqual([]);
  });

  it('keeps only the capitals of short forms and product names', () => {
    expect(titleCaseWords('Purchase Order Type', SETTINGS_KEEPS_CAPITALS)).toEqual(['Order', 'Type']);
    expect(titleCaseWords('Single sign-on URL', SETTINGS_KEEPS_CAPITALS)).toEqual([]);
    expect(titleCaseWords('LP types', SETTINGS_KEEPS_CAPITALS)).toEqual([]);
    expect(brokenWords('Locus is activated. Click to deactivate')).toEqual([]);
    expect(brokenWords('Locus is activated. Click To Deactivate')).toEqual(['To', 'Deactivate']);
  });
});
