import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SpinnerGraphic } from './spinner';
it('announces a default loading state and accepts the app classes', () => {
  const html = renderToStaticMarkup(<SpinnerGraphic className="inline-flex shrink-0" />);
  expect(html).toContain('role="status"');
  expect(html).toContain('aria-label="Loading"');
  expect(html).toContain('width:16px');
  expect(html).toContain('class="inline-flex shrink-0"');
});
it('lets a parent own the busy announcement', () => {
  const html = renderToStaticMarkup(<SpinnerGraphic size="lg" label={null} />);
  expect(html).toContain('aria-hidden="true"');
  expect(html).not.toContain('role="status"');
  expect(html).toContain('height:32px');
});
