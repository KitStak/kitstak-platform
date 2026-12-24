import { readFileSync } from 'node:fs';
import { is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import * as schema from '@/server/db/schema';

/** Tables the export leaves out on purpose. README.txt and the header of the module say so too. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  userPrefs: 'personal preferences',
  favorites: 'personal',
  recents: 'personal: recently opened items',
  notifications: 'personal',
  wizardDrafts: 'personal: unfinished program drafts',
  taskLabels: 'in tasks.csv, as the names of the labels of each task',
  automationRuns: 'internal job table',
  integrationEvents: 'internal job table',
  recordTriggerRuns: 'internal job table',
};

it('exports every table of Projects, or names it as left out (F-149)', () => {
  const source = readFileSync(new URL('./export-everything.ts', import.meta.url), 'utf8');
  const exported = new Set([...source.matchAll(/\btable: pm\.(\w+)/g)].map((match) => match[1]));
  const tables = Object.entries(schema)
    .filter(([, value]) => is(value, PgTable))
    .map(([name]) => name);
  expect(tables.length).toBeGreaterThan(40);
  // A new table fails here until someone decides: add a file to the export, or a reason above.
  expect(tables.filter((name) => !exported.has(name)).sort()).toEqual(Object.keys(LEFT_OUT).sort());
});
