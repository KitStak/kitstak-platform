import { describe, expect, it } from 'vitest';
import { defaultAssignee } from './default-assignee';

describe('defaultAssignee', () => {
  it('assigns you on Home and My work', () => {
    expect(defaultAssignee(undefined, '/', 'me')).toBe('me');
    expect(defaultAssignee(undefined, '/my-work', 'me')).toBe('me');
  });

  it('starts unassigned anywhere else', () => {
    expect(defaultAssignee(undefined, '/p/OPS/board', 'me')).toBeNull();
  });

  it('keeps what the opener asked for', () => {
    expect(defaultAssignee(null, '/', 'me')).toBeNull();
    expect(defaultAssignee('sam', '/my-work', 'me')).toBe('sam');
  });
});
