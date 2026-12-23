// @vitest-environment jsdom
/**
 * AZ-10, PR-11 (OR-70 option b): the role editor does not present a permission that nothing checks
 * as protection. Every key on the unchecked list carries "Not enforced yet" beside its checkbox,
 * and no checked key does.
 */
import '../foundation-f4b/dom-shims';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { UNCHECKED_WMS_KEYS } from '@kitstak/permissions/apps/wms-unchecked';
import {
  NOT_ENFORCED_HINT,
  NOT_ENFORCED_LABEL,
  PermissionMatrix,
} from '@/components/admin/roles/permission-matrix';
import { PERMISSION_MATRIX } from '@/lib/grid-defs/admin/roles';

describe('role editor: permissions that nothing checks yet', () => {
  it('offers every unchecked key in the matrix, so each one can be marked', () => {
    const offered = new Set(PERMISSION_MATRIX.flatMap((group) => group.keys));
    expect(UNCHECKED_WMS_KEYS.filter((key) => !offered.has(key))).toEqual([]);
    expect(UNCHECKED_WMS_KEYS.length).toBeGreaterThan(0);
  });

  it('marks each of them "Not enforced yet" and marks nothing else', async () => {
    render(<PermissionMatrix value={[]} onChange={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: /expand all/i }));
    const marks = screen.getAllByText(NOT_ENFORCED_LABEL);
    expect(marks).toHaveLength(UNCHECKED_WMS_KEYS.length);
    for (const mark of marks) expect(mark.getAttribute('title')).toBe(NOT_ENFORCED_HINT);

    const actions = PERMISSION_MATRIX.flatMap((group) =>
      group.sections.flatMap((section) => section.pages.flatMap((page) => page.actions)),
    );
    const total = actions.length;
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThanOrEqual(total);
    expect(total - marks.length).toBeGreaterThan(marks.length);
  });
});
