import { describe, it, expect } from 'vitest';
import {
  pulseRecordChecks,
  pulseRecordReads,
  validPulseRecordRead,
  mockPulseRecord,
} from '../scripts/pulse-record-reads';

const roles = ['owner', 'admin', 'manager', 'supervisor', 'viewer', 'none'];
const ids: Record<string, string> = { jobId: 'j', missingJobId: 'gone', missingRecordId: 'missing' };
describe('Pulse record exchanges', () => {
  it('covers every manifest entry and fixture variant for all six roles', () => {
    const counts = { 200: 0, 403: 0, 404: 0 };
    for (const role of roles) {
      const paths = new Set<string>();
      for (const [route, status, key] of pulseRecordChecks(role)) {
        const { path } = pulseRecordReads[route as keyof typeof pulseRecordReads];
        const id = key ? ids[key] : undefined;
        expect(path.includes(':id')).toBe(Boolean(id));
        paths.add(path.replace(':id', id ?? ''));
        counts[status]++;
        if (status === 200) {
          const data = mockPulseRecord(route, role, id);
          expect(validPulseRecordRead(route, data, role, id), route).toBe(true);
          for (const bad of [undefined, null, {}, [{}]])
            expect(validPulseRecordRead(route, bad, role, id)).toBe(false);
        }
      }
      expect(paths.size).toBe(41);
      expect(new Set(pulseRecordChecks(role).map(([name]) => name)).size).toBe(37);
    }
    expect(counts).toEqual({ 200: 163, 403: 50, 404: 33 });
  });
  it('enforces grants before missing record status', () => {
    for (const role of roles) {
      const response = (key: string) =>
        pulseRecordChecks(role).find(
          ([route, , fixture]) => route === 'pulse.quote-from-job' && fixture === key,
        )?.[1];
      const denied = ['supervisor', 'none'].includes(role);
      expect(response('jobId')).toBe(denied ? 403 : 200);
      expect(response('missingJobId')).toBe(denied ? 403 : 404);
    }
    expect(() => pulseRecordChecks('bad')).toThrow();
  });
  it.each(['pulse.job-plans', 'pulse.job-prices', 'pulse.quote-from-job'])(
    'rejects wrong job in %s',
    (route) => {
      const ok = mockPulseRecord(route, 'owner', 'j');
      expect(validPulseRecordRead(route, ok, 'owner', 'other')).toBe(false);
    },
  );
  it.each(['pulse.profit', 'pulse.job-days'])('checks masked totals and all detail rows for %s', (route) => {
    const data = mockPulseRecord(route, 'supervisor', 'j') as {
      total: Record<string, unknown>;
      rows: Record<string, unknown>[];
    };
    for (const field of ['marginBp', 'revenueCents', 'costCents', 'profitCents']) {
      for (const value of [0, undefined]) {
        const changed = { ...data.total, [field]: value };
        expect(validPulseRecordRead(route, { ...data, total: changed }, 'supervisor')).toBe(false);
        expect(validPulseRecordRead(route, { ...data, rows: [...data.rows, changed] }, 'supervisor')).toBe(
          false,
        );
      }
    }
  });
  it('checks price masking separately from job identity', () => {
    const data = mockPulseRecord('pulse.job-prices', 'supervisor', 'j') as Record<string, unknown>[];
    for (const field of ['unitPrice', 'billRateCents', 'materialCostPerUnit']) {
      expect(validPulseRecordRead('pulse.job-prices', [{ ...data[0], [field]: 0 }], 'supervisor', 'j')).toBe(
        false,
      );
    }
  });
});
