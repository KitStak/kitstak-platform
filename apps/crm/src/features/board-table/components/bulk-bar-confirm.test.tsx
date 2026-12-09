/**
 * KS-17 (F-46): Delete in the bulk bar removed every selected row at once with no confirm. It now
 * asks first, and nothing is removed until the confirm button is pressed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(join(__dirname, 'bulk-bar.tsx'), 'utf8');

describe('bulk bar delete asks first (KS-17)', () => {
  it('opens a confirm instead of deleting on click', () => {
    const button = source.slice(source.indexOf('testId="bulk-delete"'), source.indexOf('<ConfirmDialog'));
    expect(button).toContain('setConfirmingDelete(true)');
    expect(button).not.toContain("removeItems(ids, 'delete')");
  });
  it('deletes only from the destructive confirm', () => {
    const dialog = source.slice(source.indexOf('<ConfirmDialog'));
    expect(dialog).toContain('destructive');
    expect(dialog.indexOf("removeItems(ids, 'delete')")).toBeGreaterThan(dialog.indexOf('onConfirm'));
  });
});
