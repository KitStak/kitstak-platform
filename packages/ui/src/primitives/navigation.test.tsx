import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Breadcrumbs } from './breadcrumbs';
import { PageHeader } from './page-header';
import { DashboardLinkProvider } from '../dashboard/link';

const trail = [
  { label: 'Projects', href: '/projects' },
  { label: 'One', href: '/one' },
];

it('uses the shell router and marks only the final location current', () => {
  const html = renderToStaticMarkup(
    <DashboardLinkProvider
      component={({ children, href }) => (
        <a data-router href={href}>
          {children}
        </a>
      )}
    >
      <Breadcrumbs items={trail} />
    </DashboardLinkProvider>,
  );
  expect(html).toContain('data-router');
  expect(html).toContain('href="/projects"');
  expect(html).not.toContain('href="/one"');
  expect(html.match(/aria-current="page"/g)).toHaveLength(1);
});

it('keeps the last parent clickable when Pulse removes the repeated title', () => {
  const html = renderToStaticMarkup(<PageHeader title="One" breadcrumbs={trail} parentTrail />);
  expect(html).toContain('href="/projects"');
  expect(html).not.toContain('aria-current');
  expect(html.match(/>One</g)).toHaveLength(1);
});

it('omits an empty parent trail', () => {
  const html = renderToStaticMarkup(<PageHeader title="One" breadcrumbs={trail.slice(1)} parentTrail />);
  expect(html).not.toContain('<nav');
});
