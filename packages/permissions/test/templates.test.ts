// Templates are exactly today's role sets under the new names (T-20 section 4.1, PR-4).
import { describe, expect, it } from 'vitest';
import { templatesFromToday } from '../scripts/today-templates';
import { TEMPLATES, appOf, getPermission, getTemplate } from '../src';

describe('role templates', () => {
  it('equal the role tables each app checks today', () => {
    expect(templatesFromToday()).toEqual(TEMPLATES);
  });

  it('grant only registry permissions of their own app', () => {
    for (const t of TEMPLATES)
      for (const p of t.permissions) {
        expect(getPermission(p), t.id + ' ' + p).toBeDefined();
        expect(appOf(p)).toBe(t.app);
      }
  });

  it('match the counts of section 4', () => {
    const size = (id: string) => getTemplate(id)?.permissions.length;
    expect(size('ledger.owner')).toBe(23);
    expect(size('ledger.admin')).toBe(21);
    expect(size('ledger.viewer')).toBe(5);
    expect(size('pulse.owner')).toBe(26);
    expect(size('wms.admin')).toBe(380);
    expect(size('wms.manager')).toBe(375);
    expect(size('wms.operator')).toBe(197);
    expect(size('wms.viewer')).toBe(66);
  });
});
