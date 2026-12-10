/** UX batch F-92 to F-97: the pure rules behind each fix. */
import { describe, expect, it } from 'vitest';
import { ME_QUERY_KEY } from '@/lib/permissions-client';
import { WAREHOUSE_SAVED_INVALIDATIONS } from '@/components/facility/warehouses/warehouse-drawer';
import { HOSPITAL_RULE_TEXT, hospitalDesignation, hospitalNotice } from '@/lib/hospital-locations';
import { isSuggestedFeeName, suggestedFeeName } from '@/lib/grid-defs/organization/billing';
import { canTakeCart, cartOptionsForJob, type CartRowLite } from '@/components/jobs/job-cart-model';
import { jobsOfWaveHref, waveResultLink } from '@/lib/grid-defs/jobs/wave-links';

describe('F-92 warehouse save refreshes the header picker', () => {
  it('invalidates /api/me (the header context picker) and the warehouse pickers', () => {
    expect(WAREHOUSE_SAVED_INVALIDATIONS).toContainEqual(ME_QUERY_KEY);
    expect(WAREHOUSE_SAVED_INVALIDATIONS).toContainEqual(['warehouses']);
  });
});

describe('F-93 hospital designation is explained where locations are set up', () => {
  it('names both rules in the helper text', () => {
    expect(HOSPITAL_RULE_TEXT).toMatch(/"Hospital"/);
    expect(HOSPITAL_RULE_TEXT).toMatch(/HOSP/);
    expect(HOSPITAL_RULE_TEXT).toMatch(/never offered as a packing station/);
  });

  it('says how the location being edited is designated', () => {
    expect(hospitalDesignation({ code: 'hosp-01' })).toBe('code');
    expect(hospitalDesignation({ code: 'A-01', groupName: ' hospital ' })).toBe('group');
    expect(hospitalNotice({ code: 'A-01', groupName: 'Bulk' })).toBeNull();
    expect(hospitalNotice({ code: '', groupName: null })).toBeNull();
    expect(hospitalNotice({ code: 'HOSP-02' })).toMatch(/code starts with HOSP/);
    expect(hospitalNotice({ code: 'A-01', groupName: 'Hospital' })).toMatch(/location group "Hospital"/);
  });
});

describe('F-94 a suggested fee name is replaced, a typed one kept', () => {
  it('recognises the names the form suggests', () => {
    expect(suggestedFeeName('Pick & Pack')).toBe('Pick & Pack fee');
    expect(suggestedFeeName('Recurring')).toBe('Monthly account fee');
    expect(isSuggestedFeeName('Pick & Pack fee')).toBe(true);
    expect(isSuggestedFeeName(' Monthly account fee ')).toBe(true);
    expect(isSuggestedFeeName('Pick & Pack fee rush')).toBe(false);
    expect(isSuggestedFeeName('')).toBe(false);
    expect(isSuggestedFeeName(null)).toBe(false);
  });
});

describe('F-96 put a job on a mobile cart from the job page', () => {
  const job = { id: 'j1', status: 'Pending', operationType: 'Picking', mobileCartId: null };
  const cart = (over: Partial<CartRowLite>): CartRowLite => ({
    id: 'c1',
    code: 'MC-01',
    status: 'Available',
    cellCount: 8,
    jobId: null,
    jobCode: null,
    allowMultipleJob: false,
    operationType: 'Picking',
    ...over,
  });

  it('offers a cart only to an open picking job without one', () => {
    expect(canTakeCart(job)).toBe(true);
    expect(canTakeCart({ ...job, status: 'In Progress' })).toBe(true);
    expect(canTakeCart({ ...job, mobileCartId: 'c1' })).toBe(false);
    expect(canTakeCart({ ...job, status: 'Completed' })).toBe(false);
    expect(canTakeCart({ ...job, operationType: 'Replenishment' })).toBe(false);
  });

  it('disables a cart busy with another job when it takes one job at a time', () => {
    const [free, busy, shared] = cartOptionsForJob(
      [
        cart({}),
        cart({ id: 'c2', code: 'MC-02', status: 'Occupied', jobId: 'j9', jobCode: 'J-9' }),
        cart({
          id: 'c3',
          code: 'MC-03',
          status: 'Occupied',
          jobId: 'j9',
          jobCode: 'J-9',
          allowMultipleJob: true,
        }),
      ],
      job,
    );
    expect(free).toMatchObject({ value: 'c1', disabled: false, description: '8 cells · Picking cart' });
    expect(busy).toMatchObject({ value: 'c2', disabled: true });
    expect(busy?.description).toMatch(/In use by J-9/);
    expect(shared).toMatchObject({ disabled: false });
    expect(shared?.description).toMatch(/also on J-9/);
  });
});

describe('F-97 a finished wave links to the jobs it created', () => {
  it('points at the jobs when there are any, else the wave log', () => {
    expect(waveResultLink({ waveNo: 'W-7', status: 'Completed', jobsCreated: 2 })).toEqual({
      label: 'View jobs',
      href: jobsOfWaveHref('W-7'),
    });
    expect(waveResultLink({ waveNo: 'W-7', status: 'Completed', jobsCreated: 0 }).label).toBe('View log');
    expect(waveResultLink({ waveNo: 'W-7', status: 'Failed', jobsCreated: 2 }).href).toBe(
      '/jobs/wave-log?q=W-7&qm=eq',
    );
    expect(jobsOfWaveHref('W-7')).toBe('/jobs?f.waveNumber=eq%3AW-7');
  });
});
