import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Button } from './primitives/button';
import { cn } from './primitives/cn';

it('keeps busy buttons disabled with a readable action and toggle state', () => {
  const html = renderToStaticMarkup(
    <Button loading pressed>
      Save changes
    </Button>,
  );
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain('disabled=""');
  expect(html).toContain('Save changes');
});

it('keeps the design system font size independent of the foreground color', () => {
  expect(cn('text-sm text-fg', 'text-2xs')).toBe('text-fg text-2xs');
});
