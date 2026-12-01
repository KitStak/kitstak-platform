import { describe, expect, it } from 'vitest';
import { noteToShow } from './status-note';

describe('noteToShow', () => {
  it('adds nothing when a listed update says it, or the empty history does', () => {
    expect(noteToShow('Waiting on labels', [{ note: 'Waiting on labels\nShips Friday' }])).toBeNull();
    expect(noteToShow('Waiting on labels', [])).toBeNull();
    expect(noteToShow(null, [{ note: 'Fine' }])).toBeNull();
  });

  it('shows a note the listed updates do not carry', () => {
    expect(noteToShow('Waiting on labels', [{ note: null }])).toBe('Waiting on labels');
  });
});
