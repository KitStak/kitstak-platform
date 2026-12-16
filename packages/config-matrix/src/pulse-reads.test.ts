import { describe, expect, it } from 'vitest';
import { pulseReads, pulseScenarios, validPulseRead } from '../scripts/pulse-reads';
import { pulseMock } from './pulse-mock';

const records = {
  jobId: '00000000-0000-4000-8000-000000000001',
  missingJobId: '00000000-0000-4000-8000-000000000000',
};
describe('Northwind Pulse reads', () => {
  it('covers the six seeded roles with successful, forbidden and missing reads', async () => {
    const counts = { 200: 0, 403: 0, 404: 0 };
    const keys = new Set<string>();
    for (const [fixture, role, ...reads] of pulseScenarios) {
      for (const [route, status, key] of reads) {
        const path = pulseReads[route as keyof typeof pulseReads].path.replace(
          ':id',
          records[key as keyof typeof records],
        );
        const url = new URL(path, 'https://mock.example');
        const response = pulseMock({
          url,
          email: fixture.email,
          org: fixture.slug,
          records,
          init: { method: 'GET' },
        });
        expect(response.status, role + ' ' + path).toBe(status);
        const body = await response.json();
        if (status === 200) expect(validPulseRead(route, role, body.data)).toBe(true);
        else expect(body.error.code).toBe(status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
        counts[status]++;
        keys.add(role + ' ' + path);
      }
    }
    expect(pulseScenarios).toHaveLength(6);
    expect(keys.size).toBe(71);
    expect(counts).toEqual({ 200: 50, 403: 16, 404: 5 });
    expect(keys.has('none /api/v1/people')).toBe(false);
  });
  it('detects leaked or omitted wage fields even with matching visibility flags', () => {
    const rate = {
      id: 'r',
      moneyHidden: false,
      wagesHidden: true,
      wageCents: null,
      payrollTaxBp: null,
      benefitsBp: null,
      otherBurdenBp: null,
      overheadPerHourCents: null,
    };
    for (const changed of [
      { wageCents: '2500' },
      { payrollTaxBp: 0 },
      { benefitsBp: undefined },
      { otherBurdenBp: 42 },
      { overheadPerHourCents: '0' },
    ]) {
      expect(validPulseRead('pulse.labor-rates', 'viewer', [{ ...rate, ...changed }])).toBe(false);
    }
    expect(validPulseRead('pulse.labor-rates', 'owner', [rate])).toBe(false);
    expect(validPulseRead('pulse.labor-rates', 'manager', [])).toBe(false);
  });
  it.each(['unitPrice', 'fixedPriceCents', 'billRateCents', 'materialCostPerUnit', 'targetMarginBp'])(
    'rejects unmasked %s on supervisor job lists and details',
    (field) => {
      const hidden = {
        id: records.jobId,
        moneyHidden: true,
        unitPrice: null,
        fixedPriceCents: null,
        billRateCents: null,
        materialCostPerUnit: null,
        targetMarginBp: null,
      };
      for (const value of [field === 'targetMarginBp' ? 0 : '0', undefined]) {
        const leaked = { ...hidden, [field]: value };
        expect(validPulseRead('pulse.job', 'supervisor', leaked)).toBe(false);
        expect(validPulseRead('pulse.jobs', 'supervisor', [hidden, leaked])).toBe(false);
      }
    },
  );
  it('distinguishes the viewer money switch from wage access and supervisor redaction', () => {
    const me = { pulseRole: 'viewer', seesWages: false, seesMoney: true };
    expect(validPulseRead('pulse.me', 'viewer', { ...me, seesWages: true })).toBe(false);
    expect(validPulseRead('pulse.me', 'viewer', { ...me, seesMoney: false })).toBe(false);
    expect(validPulseRead('pulse.job', 'supervisor', { id: records.jobId, moneyHidden: false })).toBe(false);
  });
});
