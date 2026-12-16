import { describe, expect, it } from 'vitest';
import { extraPulseChecks, extraPulseReads, validExtraPulseRead } from '../scripts/pulse-extra-reads';
import { pulseScenarios } from '../scripts/pulse-reads';
import { pulseExtraMock } from './pulse-extra-mock';

describe('Pulse fixed reads', () => {
  it('checks all 21 independent mock exchanges for each Northwind role', async () => {
    const paths = new Set(Object.values(extraPulseReads).map((r) => r.path));
    expect(paths.size).toBe(21);
    const counts = { 200: 0, 403: 0 };
    for (const [fixture, role] of pulseScenarios) {
      const checks = extraPulseChecks(role);
      expect(checks.map(([route]) => route)).toEqual(Object.keys(extraPulseReads));
      for (const [key, status] of checks) {
        const route = key as keyof typeof extraPulseReads;
        const url = new URL(extraPulseReads[route].path, 'https://mock.example');
        const response = pulseExtraMock({
          url,
          email: fixture.email,
          org: fixture.slug,
          init: { method: 'GET' },
          records: {},
        });
        const body = await response.json();
        expect(response.status, role + ' ' + route).toBe(status);
        if (status === 200) {
          expect(validExtraPulseRead(route, body.data, role), route).toBe(true);
          counts[200]++;
        } else {
          expect(body).toEqual({ error: { code: 'FORBIDDEN' } });
          counts[403]++;
        }
      }
    }
    expect(counts).toEqual({ 200: 103, 403: 23 });
  });
  it('rejects unknown routes, failed exchanges and incomplete rows', () => {
    expect(() => extraPulseChecks('unknown')).toThrow();
    expect(validExtraPulseRead('pulse.unknown', [], 'owner')).toBe(false);
    for (const route of Object.keys(extraPulseReads)) {
      for (const bad of [undefined, null, { error: 'FORBIDDEN' }, [{}], [{ id: 'missing_fields' }]])
        expect(validExtraPulseRead(route, bad, 'owner')).toBe(false);
    }
    expect(validExtraPulseRead('pulse.views', [{ id: 'a', page: 'jobs' }, { id: 'b' }], 'owner')).toBe(false);
    expect(validExtraPulseRead('pulse.jobs-deleted', [], 'owner')).toBe(true);
  });
  it('only accepts an empty inbox for an unassigned member', () => {
    expect(validExtraPulseRead('pulse.notifications', [], 'none')).toBe(true);
    expect(validExtraPulseRead('pulse.notifications', [{ id: 'a', kind: 'alert' }], 'none')).toBe(false);
  });
  it('checks the unread count as a nonnegative integer', () => {
    expect(validExtraPulseRead('pulse.alerts-unread', { count: 0 }, 'owner')).toBe(true);
    for (const count of [-1, 0.1, '2', null, Infinity])
      expect(validExtraPulseRead('pulse.alerts-unread', { count }, 'owner')).toBe(false);
  });
});
