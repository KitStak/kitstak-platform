// Templates are exactly today's role sets under the new names (T-20 section 4.1, PR-4).
import { describe, expect, it } from 'vitest';
import { templatesFromToday } from '../scripts/today-templates';
import { readFileSync } from 'node:fs';
import { TEMPLATES, appOf, fromToday, getPermission, getTemplate } from '../src';
import { homeApp } from '../src/ids';

describe('role templates', () => {
  it('equal the role tables each app checks today', () => {
    expect(templatesFromToday()).toEqual(TEMPLATES);
  });

  it('grant only registry permissions of their own app', () => {
    for (const t of TEMPLATES)
      for (const p of t.permissions) {
        expect(getPermission(p), t.id + ' ' + p).toBeDefined();
        expect(homeApp(appOf(p))).toBe(t.app);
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
    expect(size('core.owner')).toBe(24);
    expect(size('core.admin')).toBe(21);
    expect(size('crm.owner')).toBe(28);
    expect(size('crm.admin')).toBe(28);
  });
});

describe('per app modules', () => {
  it.each(['ledger', 'crew', 'pulse', 'projects', 'wms', 'core', 'crm'])(
    '%s maps each name it checks to the registry id, and ships no registry',
    async (app) => {
      const mod = (await import(`../src/apps/${app}.ts`)) as {
        NAMES: Record<string, string>;
        MANY_NAMES: Record<string, string[]>;
      };
      for (const [name, id] of Object.entries(mod.NAMES)) expect(fromToday(app, name)).toEqual([id]);
      for (const [name, ids] of Object.entries(mod.MANY_NAMES)) expect(fromToday(app, name)).toEqual(ids);
      const src = readFileSync(`src/apps/${app}.ts`, 'utf8');
      expect(src.match(/^import .*$/gm)).toEqual(["import type { RoleTemplate } from '../types';"]);
      const effective = readFileSync('src/effective.ts', 'utf8');
      expect(effective).not.toMatch(/from '\.\/registry/);
    },
  );
});
