import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { crewReads, crewScenarios } from '../scripts/crew-reads';

it('pairs each direct Crew GET with its real permission and response format', () => {
  const paths = [
    'me',
    'notifications',
    'schedule',
    'time/week',
    'time/person?person=:id',
    'files/:id',
    'people/:id/panel',
    'agencies/:id/panel',
    'payroll/:id.csv',
    'import/:id/errors.csv',
    'export/attendance.csv',
    'export/certifications.csv',
    'export/everything.zip',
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
    const path = spec.path
      .split('?')[0]!
      .replace('/files/:id', '/files/[id]')
      .replace('/people/:id/', '/people/[id]/')
      .replace('/agencies/:id/', '/agencies/[vendorId]/')
      .replace('/payroll/:id.csv', '/payroll/[file]')
      .replace('/import/:id/', '/import/[batchId]/');
    const source = readFileSync(
      new URL('../../../apps/crew/src/app' + path + '/route.ts', import.meta.url),
      'utf8',
    );
    const csv = spec.path.endsWith('.csv');
    const zip = spec.path.endsWith('.zip');
    expect('format' in spec ? spec.format : undefined).toBe(csv ? 'csv' : zip ? 'zip' : undefined);
    const wrapper = csv ? 'csvRoute' : zip || path.endsWith('/files/[id]') ? 'apiFileRoute' : 'apiRoute';
    expect(source).toMatch(new RegExp('export const GET = ' + wrapper + '(?:<[^>]+>)?\\('));
    const checks = spec.permission.split(' | ').map((permission) => "'" + permission + "'");
    expect(source).toContain(
      'permission: ' + (checks.length === 1 ? checks[0] : '[' + checks.join(', ') + ']'),
    );
  }
});

it('covers the seeded Crew roles, distinguishing workspace and product viewers and both supervisor scopes', () => {
  expect(new Set(crewScenarios.map(([fixture]) => fixture.email)).size).toBe(11);
  expect(new Set(crewScenarios.map(([, role]) => role)).size).toBe(11);
  expect(crewScenarios.flatMap(([, , ...checks]) => checks)).toHaveLength(200);
  const allowed: Record<string, number> = {
    owner: 14,
    'synthetic-admin': 14,
    supervisor: 13,
    'northwind-supervisor': 13,
    payroll: 13,
    lead: 6,
    viewer: 4,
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
    const payroll = ['owner', 'synthetic-admin', 'payroll'].includes(label);
    const imports = payroll || label === 'supervisor' || label === 'northwind-supervisor';
    expect(checks.filter(([, , key]) => key?.startsWith('missing'))).toEqual([
      ['crew.agency-panel', imports ? 404 : 403, 'missingAgencyId'],
      ['crew.file', 404, 'missingFileId'],
      ['crew.payroll', payroll ? 404 : 403, 'missingPayrollId'],
      ['crew.import-errors', imports ? 404 : 403, 'missingBatchId'],
    ]);
    const time = checks.filter(([route]) => route === 'crew.time');
    expect(time).toEqual([
      ['crew.time', role === 'viewer' || role === 'none' ? 403 : 200, person],
      ...(label === 'supervisor' ? [['crew.time', 403, 'hiddenPersonId']] : []),
    ]);
    expect(checks.filter(([route]) => route === 'crew.person-panel')).toEqual([
      ['crew.person-panel', role === 'none' ? 403 : 200, person],
      ...(label === 'supervisor' ? [['crew.person-panel', 404, 'hiddenPersonId']] : []),
    ]);
  }
});
