import type { Read, Scenario } from './ci-paired';
import { reads } from './read-routes';

const csv = (stream: string) =>
  ({
    app: 'crew',
    path: '/api/v1/export/' + stream + '.csv',
    format: 'csv',
    permission: 'export:run',
  }) as const;

export const crewReads = {
  'crew.me': { app: 'crew', path: reads.crew, permission: 'membership' },
  'crew.notifications': { app: 'crew', path: '/api/v1/notifications', permission: 'membership' },
  'crew.schedule': { app: 'crew', path: '/api/v1/schedule', permission: 'schedule:read' },
  'crew.week': { app: 'crew', path: '/api/v1/time/week', permission: 'crew:read' },
  'crew.time': { app: 'crew', path: '/api/v1/time/person?person=:id', permission: 'crew:read | self:read' },
  // Bridge scope: crew.people + crew.schedule + crew.attendance + crew.pay, each checked per person on the server.
  'crew.person-panel': { app: 'crew', path: '/api/v1/people/:id/panel', permission: 'crew:read' },
  'crew.agency-panel': { app: 'crew', path: '/api/v1/agencies/:id/panel', permission: 'person:manage' },
  'crew.file': { app: 'crew', path: '/api/v1/files/:id', permission: 'crew:read | self:read' },
  'crew.payroll': {
    app: 'crew',
    path: '/api/v1/payroll/:id.csv',
    format: 'csv',
    permission: 'export:payroll',
  },
  'crew.import-errors': {
    app: 'crew',
    path: '/api/v1/import/:id/errors.csv',
    format: 'csv',
    permission: 'import:run',
  },
  'crew.people': csv('people'),
  'crew.attendance': csv('attendance'),
  'crew.certifications': csv('certifications'),
  'crew.hours': csv('hours'),
  'crew.plan-inputs': csv('plan_inputs'),
  'crew.punches': csv('punches'),
  'crew.skills': csv('skills'),
  // The export right opens the route. Only an owner or admin of Crew gets the ZIP; the paired
  // check reads its signature, never the records.
  'crew.everything': {
    app: 'crew',
    path: '/api/v1/export/everything.zip',
    format: 'zip',
    permission: 'export:run',
  },
} as const;

type CrewRole = 'admin' | 'owner' | 'payroll' | 'supervisor' | 'lead' | 'viewer' | 'none';

// Expected results from the Crew GET comparison, with an explicit Crew viewer
// in addition to the workspace viewer. The original demo has no Crew admin.
function scenario(alias: string, label: string, role: CrewRole, kitstak = false): Scenario {
  const fixture = kitstak
    ? { email: alias + '@example.test', slug: 'kitstak' }
    : { email: alias + '@northwind-robotics.example', slug: 'northwind-robotics' };
  const time = role === 'none' || role === 'viewer' ? 403 : 200;
  const download =
    role === 'admin' || role === 'owner' || role === 'supervisor' || role === 'payroll' ? 200 : 403;
  const checks: Read[] = [
    ['crew.me', 200, role],
    ['crew.notifications', 200],
    ['crew.schedule', role === 'none' ? 403 : 200],
    ['crew.week', time],
    ['crew.time', time, kitstak ? 'visiblePersonId' : 'personId'],
    // A viewer reads people but not time cards, so the panel opens for one where the time card does not.
    ['crew.person-panel', role === 'none' ? 403 : 200, kitstak ? 'visiblePersonId' : 'personId'],
    ['crew.agency-panel', download === 200 ? 404 : 403, 'missingAgencyId'],
    // The baseline conceals missing files from every role. Payroll and
    // import check the role before looking for the missing record.
    ['crew.file', 404, 'missingFileId'],
    [
      'crew.payroll',
      role === 'owner' || role === 'admin' || role === 'payroll' ? 404 : 403,
      'missingPayrollId',
    ],
    ['crew.import-errors', download === 200 ? 404 : 403, 'missingBatchId'],
    ['crew.people', download],
    ['crew.attendance', download],
    ['crew.certifications', download],
    ['crew.hours', download],
    ['crew.plan-inputs', download],
    ['crew.punches', download],
    ['crew.skills', download],
    // Without the export right the file route answers 404. With it, anyone but an owner or admin is refused.
    ['crew.everything', role === 'owner' || role === 'admin' ? 200 : download === 200 ? 403 : 404],
  ];
  if (kitstak && role === 'supervisor')
    checks.push(
      ['crew.time', 403, 'hiddenPersonId'],
      // A person at a site the supervisor does not have is not found, so the panel shows nothing of them.
      ['crew.person-panel', 404, 'hiddenPersonId'],
    );
  return [fixture, label, ...checks];
}

// Both disposable copies assign Hannah a synthetic Crew admin role before backfill.
export const crewScenarios: Scenario[] = [
  scenario('crew-supervisor', 'supervisor', 'supervisor', true),
  scenario('crew-viewer', 'viewer', 'viewer', true),
  scenario('crew-payroll', 'payroll', 'payroll', true),
  scenario('maya', 'owner', 'owner'),
  scenario('daniel', 'northwind-supervisor', 'supervisor'),
  scenario('ethan', 'lead', 'lead'),
  scenario('sofia', 'member1', 'none'),
  scenario('liam', 'member2', 'none'),
  scenario('hannah', 'synthetic-admin', 'admin'),
  scenario('aisha', 'org-viewer', 'none'),
  scenario('lucas', 'none', 'none'),
];
