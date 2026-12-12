/**
 * Link pickers and the sibling rule (CR-4, F-127): at full access every choice can be picked; while
 * the app is view only only "Not linked" can, so a link can be cleared but not changed or made.
 */
import { describe, expect, it } from 'vitest';
import { linkChoices, NOT_LINKED } from './link-choices';

const SITES = [
  { value: 'a', label: 'Main floor (main)' },
  { value: 'b', label: 'Dock (dock)' },
];

describe('linkChoices', () => {
  it('offers "Not linked" and every option at full access', () => {
    expect(linkChoices(SITES, false)).toEqual([{ value: NOT_LINKED, label: 'Not linked' }, ...SITES]);
  });

  it('keeps only "Not linked" pickable while the app is view only', () => {
    const choices = linkChoices(SITES, true);
    expect(choices.map((choice) => choice.value)).toEqual([NOT_LINKED, 'a', 'b']);
    expect(choices.filter((choice) => !choice.disabled).map((choice) => choice.value)).toEqual([NOT_LINKED]);
    // The current link still shows by its name.
    expect(choices.find((choice) => choice.value === 'a')?.label).toBe('Main floor (main)');
  });
});
