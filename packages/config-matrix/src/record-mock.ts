import type { MatrixApp } from './configurations';
import { recordReads } from '../scripts/record-reads';
import { crmRecordChecks, mockCrmRecord } from '../scripts/crm-record-reads';
import { projectsRecordChecks, mockProjectsRecord } from '../scripts/projects-record-reads';
import { pulseRecordChecks, mockPulseRecord } from '../scripts/pulse-record-reads';
import { wmsRecordChecks, mockWmsRecord } from '../scripts/wms-record-reads';
import { wmsListChecks, mockWmsList } from '../scripts/wms-list-reads';

const northwind = {
  maya: 'owner',
  daniel: 'admin',
  sofia: 'member1',
  liam: 'member2',
  hannah: 'member3',
  ethan: 'member4',
  aisha: 'viewer',
  lucas: 'guest',
};
const accounts = {
  crm: northwind,
  projects: northwind,
  pulse: {
    maya: 'owner',
    daniel: 'admin',
    sofia: 'manager',
    hannah: 'supervisor',
    aisha: 'viewer',
    lucas: 'none',
  },
  wms: {
    'warehouse-owner': 'admin',
    'warehouse-manager': 'manager',
    'warehouse-viewer': 'viewer',
    'warehouse-operator': 'operator',
    'warehouse-client': 'client',
    maya: 'unprovisioned',
  },
};

// Protocol responses for the fixed CI fixtures. Each product's tests pin the role matrix.
// Hosted comparisons check the same expected statuses against both running applications.
export function recordMock(app: MatrixApp, ids: Record<string, string>) {
  const responses = new Map<string, () => Response>();
  if (app === 'crm' || app === 'projects' || app === 'pulse' || app === 'wms') {
    const groups: Record<
      keyof typeof accounts,
      readonly (readonly [typeof crmRecordChecks, typeof mockCrmRecord])[]
    > = {
      crm: [[crmRecordChecks, mockCrmRecord]],
      projects: [[projectsRecordChecks, mockProjectsRecord]],
      pulse: [[pulseRecordChecks, mockPulseRecord]],
      wms: [
        [wmsRecordChecks, mockWmsRecord],
        [wmsListChecks, mockWmsList],
      ],
    } as const;
    for (const [alias, role] of Object.entries(accounts[app])) {
      for (const [cases, fixture] of groups[app]) {
        for (const [name, status, key] of cases(role)) {
          const route: { app: MatrixApp; path: string; format?: string } =
            recordReads[name as keyof typeof recordReads];
          const id = key ? ids[key] : undefined;
          if (route.app !== app || route.path.includes(':id') !== Boolean(id))
            throw Error('Unexpected record fixture');
          const lookup = alias + ' ' + route.path.replaceAll(':id', id ?? '');
          if (responses.has(lookup)) throw Error('Repeated record comparison ' + lookup.split(' ')[1]);
          responses.set(lookup, () =>
            status === 200
              ? route.format === 'zip'
                ? // Only the ZIP signature: the paired check never reads exported records.
                  new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
                    headers: { 'content-type': 'application/zip' },
                  })
                : Response.json({ data: fixture(name, role, id) })
              : Response.json({ error: { code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND' } }, { status }),
          );
        }
      }
    }
  }
  return (email: string, url: URL) =>
    responses.get(email.split('@')[0] + ' ' + url.pathname + url.search)?.();
}
