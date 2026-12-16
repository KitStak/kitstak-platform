/** The frozen list of what a platform API token can run here. Change it on purpose, or not at all. */
import { OPERATION_CHECKS } from './operation-checks';
import { matchesActionPolicy, findAgentAction } from '@kitstak/db/agent-endpoint';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/server/auth', () => ({ auth: {} }));
const { AGENT_ACTIONS } = await import('./actions');
const { MAX_MANY } = await import('./guarded');

const READS = [
  'accounts.list',
  'customers.get',
  'customers.list',
  'imports.get',
  'imports.rows',
  'imports.template',
  'invoices.get',
  'invoices.list',
  'items.list',
  'journal.get',
  'journal.list',
  'reports.trial_balance',
  'tax_rates.list',
  'terms.list',
  'vendors.get',
  'vendors.list',
];
const WRITES = [
  'accounts.create',
  'accounts.update',
  'customers.create',
  'customers.update',
  'customers.update_many',
  'imports.check',
  'imports.commit',
  'imports.discard',
  'invoices.create_draft',
  'items.create',
  'items.update',
  'tax_rates.create',
  'tax_rates.update',
  'terms.create',
  'terms.update',
  'vendors.create',
  'vendors.update',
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

  it('has nothing that posts, sends, voids, credits, reverses, deletes, archives, or sets a role, default or mapping', () => {
    for (const name of named('write')) {
      expect(name).not.toMatch(
        /post|send|email|link|void|credit|apply|reverse|journal|recurring|delete|remove|archive|role|member|setting|default|mapping|period|close|pay|bank/,
      );
    }
    expect(named('write').filter((name) => name.startsWith('invoices.'))).toEqual(['invoices.create_draft']);
  });

  it('finds own names only', () => {
    expect(findAgentAction(AGENT_ACTIONS, 'customers.create')).not.toBeNull();
    for (const name of ['constructor', '__proto__', 'toString', 'invoices.send', ''])
      expect(findAgentAction(AGENT_ACTIONS, name)).toBeNull();
  });

  it('counts the records of a batch and caps it', () => {
    expect(AGENT_ACTIONS['customers.update_many']!.records({ entries: [{}, {}, {}] })).toBe(3);
    expect(AGENT_ACTIONS['imports.check']!.records({ rows: Array.from({ length: 1000 }, () => []) })).toBe(
      100,
    );
    const entry = { id: '11111111-1111-4111-8111-111111111111', version: 0, patch: {} };
    expect(() =>
      AGENT_ACTIONS['customers.update_many']!.schema.parse({
        entries: Array.from({ length: MAX_MANY + 1 }, () => entry),
      }),
    ).toThrow();
  });

  it('a patch keeps a missing field missing', () => {
    for (const action of [
      'customers.update',
      'vendors.update',
      'items.update',
      'tax_rates.update',
      'terms.update',
      'accounts.update',
    ]) {
      const parsed = AGENT_ACTIONS[action]!.schema.parse({
        id: '11111111-1111-4111-8111-111111111111',
        version: 1,
        patch: {},
      }) as { patch: object };
      expect(Object.keys(parsed.patch), action).toEqual([]);
    }
  });
});

it('binds every frozen action to its registered checks and scope', () => {
  expect([...new Set(Object.values(OPERATION_CHECKS).flat())].sort()).toEqual([...READS, ...WRITES].sort());
  for (const [name, action] of Object.entries(AGENT_ACTIONS)) {
    expect(matchesActionPolicy('ledger', name, action.level, OPERATION_CHECKS), name).toBe(true);
  }
});
