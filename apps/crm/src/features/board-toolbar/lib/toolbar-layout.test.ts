import { describe, expect, it } from 'vitest';
import { toolbarLayout } from './toolbar-layout';

describe('toolbarLayout', () => {
  it('drops labels, then controls, as the table toolbar narrows', () => {
    expect(toolbarLayout({ width: 900, isTable: true, isDirty: false })).toMatchObject({
      iconOnly: false,
      compact: false,
    });
    expect(toolbarLayout({ width: 600, isTable: true, isDirty: false })).toMatchObject({
      iconOnly: true,
      compact: false,
    });
    expect(toolbarLayout({ width: 340, isTable: true, isDirty: false })).toMatchObject({
      iconOnly: true,
      compact: true,
    });
  });

  it('leaves room for Save to this view', () => {
    expect(toolbarLayout({ width: 900, isTable: true, isDirty: true }).iconOnly).toBe(true);
  });

  it('keeps every label at its own basis for the other view types', () => {
    for (const isDirty of [false, true]) {
      const { basis } = toolbarLayout({ width: 0, isTable: false, isDirty });
      expect(toolbarLayout({ width: basis, isTable: false, isDirty })).toMatchObject({
        iconOnly: false,
        compact: false,
      });
    }
  });
});
