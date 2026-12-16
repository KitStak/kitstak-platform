/** The frozen list of what a platform API token can run here. Change it on purpose, or not at all. */
import { OPERATION_CHECKS } from './operation-checks';
import { matchesActionPolicy, findAgentAction } from '@kitstak/db/agent-endpoint';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/server/auth', () => ({ auth: {} }));
const { AGENT_ACTIONS, MAX_ENTRIES, MAX_PRODUCTION_LINES } = await import('./actions');

const READS = [
  'clients.list',
  'costs.list',
  'imports.get',
  'imports.rows',
  'imports.streams',
  'imports.template',
  'indirect.list',
  'items.list',
  'job_types.list',
  'jobs.get',
  'jobs.list',
  'labor_classes.list',
  'labor_rates.list',
  'labor_rates.preview',
  'materials.list',
  'paid_hours.list',
  'people.list',
  'production.day',
  'production.list',
  'revenue.list',
  'service_entries.list',
  'services.list',
  'settings.get',
  'sites.list',
];
const WRITES = [
  'clients.create',
  'clients.update',
  'costs.save',
  'costs.save_many',
  'imports.add_rows',
  'imports.check',
  'imports.commit',
  'imports.create',
  'imports.discard',
  'imports.undo',
  'indirect.save',
  'indirect.save_many',
  'items.create',
  'items.update',
  'job_types.create',
  'job_types.update',
  'jobs.archive',
  'jobs.create',
  'jobs.save_plan',
  'jobs.set_price',
  'jobs.set_status',
  'jobs.update',
  'labor_classes.create',
  'labor_classes.update',
  'labor_rates.create',
  'labor_rates.update',
  'materials.save',
  'materials.save_many',
  'notes.add',
  'paid_hours.save',
  'paid_hours.save_many',
  'production.save',
  'production.save_many',
  'revenue.save',
  'revenue.save_many',
  'service_entries.save',
  'service_entries.save_many',
  'services.create',
  'services.update',
  'sites.create',
  'sites.update',
];

const named = (level: 'read' | 'write') =>
  Object.entries(AGENT_ACTIONS)
    .flatMap(([name, action]) => (action.level === level ? [name] : []))
    .sort();

describe('agent actions', () => {
  it('is exactly this list', () => {
    expect(named('read')).toEqual(READS);
    expect(named('write')).toEqual(WRITES);
  });

  it('has no delete, close, reopen, role, setting, device, punch, link or program action', () => {
    for (const name of Object.keys(AGENT_ACTIONS)) {
      expect(name).not.toMatch(
        /delete|remove|restore|purge|sample|close|reopen|period|(?<!p)review|role|member|money|device|kiosk|pin|punch|link|program|alert|report|goal|target/,
      );
    }
    expect(named('write').filter((name) => name.startsWith('settings'))).toEqual([]);
  });

  it('finds own names only', () => {
    expect(findAgentAction(AGENT_ACTIONS, 'jobs.create')).not.toBeNull();
    for (const name of ['constructor', '__proto__', 'toString', 'jobs.delete', ''])
      expect(findAgentAction(AGENT_ACTIONS, name)).toBeNull();
  });

  it('counts the records of a batch and caps it', () => {
    expect(AGENT_ACTIONS['production.save_many']!.records({ entries: [{}, {}, {}] })).toBe(3);
    expect(AGENT_ACTIONS['costs.save_many']!.records({ entries: [{}, {}] })).toBe(2);
    expect(
      AGENT_ACTIONS['imports.add_rows']!.records({ rows: Array.from({ length: 1000 }, () => ({})) }),
    ).toBe(100);
    expect(
      AGENT_ACTIONS['production.save_many']!.refuse({
        entries: Array.from({ length: MAX_PRODUCTION_LINES + 1 }, () => ({})),
      }),
    ).toMatch(/at most 500/);
    const cost = { costDate: '2026-12-01', category: 'freight', amountCents: 1 };
    expect(() =>
      AGENT_ACTIONS['costs.save_many']!.schema.parse({
        entries: Array.from({ length: MAX_ENTRIES + 1 }, () => cost),
      }),
    ).toThrow();
  });
});

it('binds every frozen action to its registered checks and scope', () => {
  expect([...new Set(Object.values(OPERATION_CHECKS).flat())].sort()).toEqual([...READS, ...WRITES].sort());
  for (const [name, action] of Object.entries(AGENT_ACTIONS)) {
    expect(matchesActionPolicy('pulse', name, action.level, OPERATION_CHECKS), name).toBe(true);
  }
});
