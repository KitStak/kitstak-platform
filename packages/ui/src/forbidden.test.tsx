import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ForbiddenScreen } from './forbidden';
it('renders accessible denial guidance and keeps navigation in the calling app', () => {
  const html = renderToStaticMarkup(
    <ForbiddenScreen
      title="Admins only"
      icon={<svg />}
      actions={<a href="/home">Home</a>}
      testId="admin-forbidden"
    >
      Ask an admin about &lt;private&gt;
    </ForbiddenScreen>,
  );
  expect(html).toContain('<h1');
  expect(html).toContain('Error 403');
  expect(html).toContain('Ask an admin about &lt;private&gt;');
  expect(html).toContain('data-testid="admin-forbidden"');
  expect(html).toContain('href="/home"');
});
