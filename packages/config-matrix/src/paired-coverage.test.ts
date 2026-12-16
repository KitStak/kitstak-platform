import { recordReads } from '../scripts/record-reads';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { crewScenarios } from '../scripts/crew-reads';
import { ledgerScenarios } from '../scripts/ledger-reads';
import { routes } from '../scripts/paired';

const inventory: Record<string, string[]> = JSON.parse(
  readFileSync(new URL('../../permissions/test/route-methods.json', import.meta.url), 'utf8'),
);

// Match actual Next route names, including the static ZIP next to the dynamic CSV route.
function pattern(path: string) {
  return path
    .split('?')[0]!
    .replace('/export/customers.csv', '/export/:id')
    .replace('/reports/trial-balance.csv', '/reports/:id')
    .replace('/payroll/:id.csv', '/payroll/:id')
    .replace(/\[[^/]+\]/g, ':id');
}

it.each(['crew', 'ledger'] as const)(
  'runs every direct %s GET with the declared permission for each comparison account',
  (app) => {
    const reviewed = new Map<string, string>();
    for (const line of inventory[app]!) {
      if (!line.startsWith('GET ') || !line.includes(' direct ')) continue;
      const [, path] = line.split(' ');
      const permissions = [...line.matchAll(/'([^']+)'/g)].map((m) => m[1]).join(' | ');
      expect(permissions, line).not.toBe('');
      expect(reviewed.has(pattern(path!)), line).toBe(false);
      reviewed.set(pattern(path!), permissions);
    }
    expect(reviewed.size).toBeGreaterThan(0);
    for (const [, label, ...cases] of app === 'crew' ? crewScenarios : ledgerScenarios) {
      const covered = new Set<string>();
      for (const [name] of cases) {
        const spec = routes[name];
        expect(spec.app).toBe(app);
        const path = pattern(spec.path);
        expect(reviewed.get(path), name).toBe(spec.permission);
        covered.add(path);
      }
      expect(covered, label).toEqual(new Set(reviewed.keys()));
    }
  },
);

it('matches every added record case to a reviewed GET and its explicit action names', () => {
  const problems: string[] = [];
  for (const [name, spec] of Object.entries(recordReads)) {
    const path = name.startsWith('pulse.report.')
      ? pattern(spec.path).replace(/\/reports\/[a-z-]+$/, '/reports/:id')
      : pattern(spec.path)
          .replace('/periods/2026-04/', '/periods/:id/')
          .replace('/lookups/po_type/', '/lookups/:id/');
    const matched = inventory[spec.app]!.filter(
      (entry) => entry.startsWith('GET ') && pattern(entry.split(' ')[1]!) === path,
    );
    if (matched.length !== 1) {
      problems.push(name + ' unmatched');
      continue;
    }
    const labels = new Set([...matched[0]!.matchAll(/'([^']+)'/g)].map((m) => m[1]));
    if (labels.size && [...labels].sort().join('|') !== spec.permission.split(' | ').sort().join('|'))
      problems.push(name + ' ' + spec.permission + ' => ' + [...labels].join('|'));
    expect(routes[name as keyof typeof recordReads]).toBe(spec);
  }
  expect(problems).toEqual([]);
});
