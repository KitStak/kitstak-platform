/** The frozen list of what a platform API token can run here. Change it on purpose, or not at all. */
import { describe, expect, it, vi } from 'vitest';
import { unknownFields } from './unknown-fields';

vi.mock('@/server/auth', () => ({ auth: {} }));
const { AGENT_ACTIONS, findAction } = await import('./actions');

const READS = ['people.list', 'programs.builds', 'programs.get', 'programs.list', 'programs.output_sheet', 'projects.get', 'projects.list', 'spaces.list', 'tasks.get'];
const WRITES = [
  'builds.cancel', 'builds.create', 'builds.create_many', 'builds.restore', 'builds.update',
  'charges.add', 'charges.update',
  'fields.create', 'labels.create', 'links.add', 'milestones.create', 'milestones.update',
  'output.log',
  'price_card.create_draft', 'price_card.publish', 'price_card.update_draft',
  'programs.create', 'programs.update', 'programs.update_settings',
  'projects.archive', 'projects.create', 'projects.update',
  'records.link',
  'schedules.create', 'schedules.end', 'schedules.pause', 'schedules.resume', 'schedules.update',
  'sections.create', 'spaces.create', 'statuses.create', 'statuses.update',
  'tasks.add_dependency', 'tasks.add_time', 'tasks.comment', 'tasks.create', 'tasks.create_many', 'tasks.move', 'tasks.set_done', 'tasks.set_labels', 'tasks.update',
  'variants.create', 'variants.restore', 'variants.retire', 'variants.save_attributes', 'variants.set_rate', 'variants.update',
];

const named = (level: 'read' | 'write') => Object.entries(AGENT_ACTIONS).flatMap(([name, action]) => (action.level === level ? [name] : [])).sort();

describe('agent actions', () => {
  it('is exactly this list', () => {
    expect(named('read')).toEqual(READS);
    expect(named('write')).toEqual([...WRITES].sort());
  });

  it('has no delete, close, reopen, sharing or Pulse action', () => {
    for (const name of Object.keys(AGENT_ACTIONS)) expect(name).not.toMatch(/delete|remove|unlink|purge|close|reopen|member|share|pulse|billing|template|automation/);
  });

  it('finds own names only', () => {
    expect(findAction('tasks.create')).not.toBeNull();
    for (const name of ['constructor', '__proto__', 'toString', 'tasks.delete', '']) expect(findAction(name)).toBeNull();
  });

  it('counts the records of a batch', () => {
    expect(AGENT_ACTIONS['tasks.create_many']!.records({ projectId: 'x', tasks: [{}, {}, {}] })).toBe(3);
    expect(AGENT_ACTIONS['output.log']!.records({ entries: [] })).toBe(1);
  });
});

describe('unknownFields', () => {
  it('names every field a schema dropped, and nothing else', () => {
    expect(unknownFields({ a: 1, b: { c: 1, d: 2 }, e: [{ f: 1, g: 2 }] }, { a: 1, b: { c: 1 }, e: [{ f: 1 }] })).toEqual(['b.d', 'e.0.g']);
    expect(unknownFields({ a: undefined, n: null }, { n: null })).toEqual([]);
    expect(unknownFields({ map: { x: 1 } }, { map: { x: 1 }, filled: true })).toEqual([]);
    expect(unknownFields([], {})).toEqual([]);
    const deep = JSON.parse(`${'{"a":'.repeat(5_000)}1${'}'.repeat(5_000)}`) as unknown;
    expect(unknownFields(deep, deep)).toHaveLength(1);
  });
});
