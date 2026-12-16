import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { crewReads, crewScenarios } from '../scripts/crew-reads';

it('pairs each earlier Crew GET with its real permission and response format', () => {
  const paths = [
    'me',
    'notifications',
    'schedule',
    'time/week',
    'time/person?person=:id',
    'export/attendance.csv',
    'export/certifications.csv',
    'export/hours.csv',
    'export/people.csv',
    'export/plan_inputs.csv',
    'export/punches.csv',
    'export/skills.csv',
  ];
  expect(
    Object.values(crewReads)
      .map((spec) => spec.path)
      .sort(),
  ).toEqual(paths.map((path) => '/api/v1/' + path).sort());
  for (const spec of Object.values(crewReads)) {
    expect(spec.app).toBe('crew');
    expect(spec).not.toHaveProperty('method');
    const path = spec.path.split('?')[0];
    const source = readFileSync(
      new URL('../../../apps/crew/src/app' + path + '/route.ts', import.meta.url),
      'utf8',
    );
    const csv = spec.path.endsWith('.csv');
    expect('format' in spec ? spec.format : undefined).toBe(csv ? 'csv' : undefined);
    expect(source).toContain('export const GET = ' + (csv ? 'csvRoute' : 'apiRoute') + '(');
    const checks = spec.permission.split(' | ').map((permission) => "'" + permission + "'");
    expect(source).toContain(
      'permission: ' + (checks.length === 1 ? checks[0] : '[' + checks.join(', ') + ']'),
    );
  }
});

it('covers the seeded Crew roles, distinguishing workspace and product viewers and both supervisor scopes', () => {
  expect(new Set(crewScenarios.map(([fixture]) => fixture.email)).size).toBe(11);
  expect(new Set(crewScenarios.map(([, role]) => role)).size).toBe(11);
  expect(crewScenarios.flatMap(([, , ...checks]) => checks)).toHaveLength(133);
  const allowed: Record<string, number> = {
    owner: 12,
    'synthetic-admin': 12,
    supervisor: 12,
    'northwind-supervisor': 12,
    payroll: 12,
    lead: 5,
    viewer: 3,
    'org-viewer': 2,
    member1: 2,
    member2: 2,
    none: 2,
  };
  for (const [fixture, label, ...checks] of crewScenarios) {
    expect(new Set(checks.map(([route]) => route))).toEqual(new Set(Object.keys(crewReads)));
    expect(checks.filter(([, status]) => status === 200)).toHaveLength(allowed[label]!);
    const role = checks.find(([route]) => route === 'crew.me')?.[2];
    if (label === 'synthetic-admin') expect(role).toBe('admin');
    if (label === 'viewer') expect(role).toBe('viewer');
    if (label === 'org-viewer') expect(role).toBe('none');
    const person = fixture.slug === 'kitstak' ? 'visiblePersonId' : 'personId';
    const time = checks.filter(([route]) => route === 'crew.time');
    expect(time).toEqual([
      ['crew.time', role === 'viewer' || role === 'none' ? 403 : 200, person],
      ...(label === 'supervisor' ? [['crew.time', 403, 'hiddenPersonId']] : []),
    ]);
  }
});
