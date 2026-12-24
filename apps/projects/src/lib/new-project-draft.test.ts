import { describe, expect, it } from 'vitest';
import { newProjectDraft, type NewProjectChoices } from './new-project-draft';

const opened: NewProjectChoices = {
  name: 'Dock refit',
  key: null,
  description: '',
  spaceId: undefined,
  ownerId: 'maya',
  startDate: '2026-12-23',
  dueDate: undefined,
  visibility: 'org',
  color: null,
  icon: null,
  includeTasks: true,
  members: [],
  crmRecord: undefined,
  customer: undefined,
};
const changed = (patch: Partial<NewProjectChoices>) =>
  newProjectDraft({ ...opened, ...patch }) !== newProjectDraft(opened);

describe('newProjectDraft', () => {
  it('sees no change in a form as it opened, or in added spaces', () => {
    expect(changed({})).toBe(false);
    expect(changed({ name: ' Dock refit ', description: '  ' })).toBe(false);
  });

  it.each<[string, Partial<NewProjectChoices>]>([
    ['name', { name: 'Dock refit 2' }],
    ['key', { key: 'DOCK' }],
    ['description', { description: 'New doors' }],
    ['space', { spaceId: 'ops' }],
    ['owner', { ownerId: 'sam' }],
    ['cleared owner', { ownerId: null }],
    ['start date', { startDate: '2027-01-04' }],
    ['due date', { dueDate: '2027-02-01' }],
    ['cleared due date', { dueDate: null }],
    ['visibility', { visibility: 'private' }],
    ['color', { color: 'red' }],
    ['icon', { icon: 'flag' }],
    ['starter tasks', { includeTasks: false }],
    ['members', { members: [{ userId: 'sam', role: 'member' }] }],
    ['CRM record', { crmRecord: { id: 'deal' } }],
    ['cleared CRM record', { crmRecord: null }],
    ['client', { customer: { id: 'acme' } }],
    ['cleared client', { customer: null }],
  ])('sees a change of %s', (_field, patch) => {
    expect(changed(patch)).toBe(true);
  });
});
