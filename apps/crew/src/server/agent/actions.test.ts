/** The frozen list of what a platform API token can run here. Change it on purpose, or not at all. */
import { OPERATION_CHECKS } from './operation-checks';
import { matchesActionPolicy, findAgentAction } from '@kitstak/db/agent-endpoint';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/server/auth', () => ({ auth: {} }));
const { AGENT_ACTIONS } = await import('./actions');
const { MAX_PEOPLE } = await import('./people');

const READS = [
  'agencies.list',
  'imports.get',
  'imports.rows',
  'imports.template',
  'labor_classes.list',
  'people.get',
  'people.list',
  'schedule.week',
  'sites.list',
  'templates.list',
];
const WRITES = [
  'agencies.create',
  'agencies.update',
  'areas.create',
  'areas.update',
  'imports.add_rows',
  'imports.check',
  'imports.commit',
  'imports.create',
  'imports.discard',
  'imports.undo',
  'labor_classes.create',
  'labor_classes.update',
  'people.create',
  'people.create_many',
  'people.update',
  'people.update_many',
  'schedule.copy_last_week',
  'shifts.add_from_templates',
  'shifts.assign',
  'shifts.assign_crew',
  'shifts.create',
  'shifts.update',
  'sites.create',
  'sites.update',
  'templates.create',
  'templates.update',
];

const named = (level: 'read' | 'write') =>
  Object.entries(AGENT_ACTIONS)
    .flatMap(([name, action]) => (action.level === level ? [name] : []))
    .sort();
const PERSON = { firstName: 'A', lastName: 'B', kind: 'temp', status: 'active', language: 'en' };

describe('agent actions', () => {
  it('is exactly this list', () => {
    expect(named('read')).toEqual(READS);
    expect(named('write')).toEqual(WRITES);
  });

  it('has no delete, archive, pay, private, PIN, badge, role, setting, link, publish, request or sample action', () => {
    for (const name of Object.keys(AGENT_ACTIONS)) {
      expect(name).not.toMatch(
        /delete|remove|archive|clear|purge|sample|pay|wage|private|pin|badge|login|role|member|setting|link|submission|publish|send|request|swap|notice|kiosk|punch|export/,
      );
    }
  });

  it('finds own names only', () => {
    expect(findAgentAction(AGENT_ACTIONS, 'people.create')).not.toBeNull();
    for (const name of ['constructor', '__proto__', 'toString', 'people.remove', ''])
      expect(findAgentAction(AGENT_ACTIONS, name)).toBeNull();
  });

  it('counts the records of a batch and caps it', () => {
    expect(AGENT_ACTIONS['people.create_many']!.records({ people: [{}, {}, {}] })).toBe(3);
    expect(AGENT_ACTIONS['people.update_many']!.records({ people: [{}, {}] })).toBe(2);
    expect(AGENT_ACTIONS['shifts.assign_crew']!.records({ personIds: ['a', 'b'] })).toBe(2);
    expect(
      AGENT_ACTIONS['imports.add_rows']!.records({ rows: Array.from({ length: 1000 }, () => ({})) }),
    ).toBe(100);
    expect(() =>
      AGENT_ACTIONS['people.create_many']!.schema.parse({
        people: Array.from({ length: MAX_PEOPLE + 1 }, () => ({ person: PERSON })),
      }),
    ).toThrow();
  });

  it('refuses pay, private details, badges and logins on a new person, in a batch too', () => {
    for (const extra of [{ pay: { wageCents: 2000 } }, { pay: {} }, { private: { privateNotes: 'x' } }]) {
      expect(AGENT_ACTIONS['people.create']!.refuse({ person: PERSON, ...extra })).toMatch(/cannot set/);
      expect(
        AGENT_ACTIONS['people.create_many']!.refuse({
          people: [{ person: PERSON }, { person: PERSON, ...extra }],
        }),
      ).toMatch(/cannot set/);
    }
    for (const extra of [{ badge: '1' }, { badge: null }, { userId: 'u' }])
      expect(AGENT_ACTIONS['people.create']!.refuse({ person: { ...PERSON, ...extra } })).toMatch(
        /badge or link a login/,
      );
    expect(AGENT_ACTIONS['people.create']!.refuse({ person: PERSON })).toBeNull();
  });
});

it('binds every frozen action to its registered checks and scope', () => {
  expect([...new Set(Object.values(OPERATION_CHECKS).flat())].sort()).toEqual([...READS, ...WRITES].sort());
  for (const [name, action] of Object.entries(AGENT_ACTIONS)) {
    expect(matchesActionPolicy('crew', name, action.level, OPERATION_CHECKS), name).toBe(true);
  }
});
