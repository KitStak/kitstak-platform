/**
 * The sibling rule in Crew's app detection (CR-4, F-127): `siblingStates` and `ledgerState` count an
 * app as connected for the `write` use (the default: syncs, link pickers, the kiosk job list) only at
 * full access, and for the `read` use (display) at full access or view only, marked read only. A
 * locked app is off for both. The access level is mocked; the rule is the real `siblingLevel`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleAccess } from '@kitstak/entitlements';

const mocks = vi.hoisted(() => ({ access: 'full' as ModuleAccess }));

const provider = vi.hoisted(() => ({ installed: true }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({
  db: { execute: async () => ({ rows: [{ exists: true, installed: provider.installed }] }) },
}));
vi.mock('@/server/db/scope', () => ({ asSystem: (_why: string, fn: () => unknown) => fn() }));
vi.mock('@kitstak/db/wms-tenants', () => ({
  findWmsTenantSchema: async () => 'wms_t_test',
  isWmsSchemaName: () => true,
}));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgSiblingLevels: async (_orgId: string, modules: readonly string[], use: 'read' | 'write') =>
      Object.fromEntries(modules.map((app) => [app, siblingLevel(mocks.access, use)])),
  };
});

const { ledgerState, resetSiblingCache, siblingStates } = await import('./sibling');
const ORG = '11111111-1111-4111-8111-111111111111';
const APPS = ['pulse', 'projects', 'wms', 'crm'] as const;

beforeEach(() => resetSiblingCache());

describe('siblingStates', () => {
  it('connects every app at full access, for both uses, never read only', async () => {
    mocks.access = 'full';
    for (const use of ['write', 'read'] as const) {
      const states = await siblingStates(ORG, use);
      for (const app of APPS) expect(states[app]).toMatchObject({ state: 'connected', readOnly: false });
      expect(states.wms.wmsSchema).toBe('wms_t_test');
    }
  });

  it('shows a view only app read only for display, and keeps it out of every write', async () => {
    mocks.access = 'read_only';
    const write = await siblingStates(ORG);
    for (const app of APPS) expect(write[app]).toMatchObject({ state: 'not_on_plan', readOnly: false });
    expect(write.wms.wmsSchema).toBeNull();
    const read = await siblingStates(ORG, 'read');
    for (const app of APPS) expect(read[app]).toMatchObject({ state: 'connected', readOnly: true });
    expect(read.wms.wmsSchema).toBe('wms_t_test');
  });

  it('hides a locked app for both uses', async () => {
    mocks.access = 'locked';
    for (const use of ['write', 'read'] as const) {
      const states = await siblingStates(ORG, use);
      for (const app of APPS) expect(states[app]).toMatchObject({ state: 'not_on_plan', readOnly: false });
    }
  });
});

describe('ledgerState', () => {
  it('follows the same rule', async () => {
    mocks.access = 'full';
    expect(await ledgerState(ORG)).toMatchObject({ state: 'connected', readOnly: false });
    mocks.access = 'read_only';
    expect(await ledgerState(ORG)).toMatchObject({ state: 'not_on_plan', readOnly: false });
    expect(await ledgerState(ORG, 'read')).toMatchObject({ state: 'connected', readOnly: true });
    mocks.access = 'locked';
    expect(await ledgerState(ORG, 'read')).toMatchObject({ state: 'not_on_plan', readOnly: false });
  });
});

it('does not advertise isolated feature tables when the providers are missing', async () => {
  mocks.access = 'full';
  provider.installed = false;
  try {
    const states = await siblingStates(ORG, 'read');
    expect(states.projects.state).toBe('not_set_up');
    expect(states.pulse.state).toBe('not_set_up');
    expect((await ledgerState(ORG)).state).toBe('not_set_up');
  } finally {
    provider.installed = true;
    resetSiblingCache();
  }
});
