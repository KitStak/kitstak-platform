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
