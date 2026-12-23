/** UX-02: one page header and one breadcrumb trail for the CRM, Projects, Pulse, Crew and Ledger. */
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Breadcrumbs } from './primitives/breadcrumbs';
import { PageHeader } from './primitives/page-header';

const APPS = ['crew', 'crm', 'ledger', 'projects', 'pulse'] as const;

describe('Breadcrumbs', () => {
  it('links the parents and marks a last step without a link as the current page', () => {
    const html = renderToStaticMarkup(
      <Breadcrumbs items={[{ label: 'People', href: '/people' }, { label: 'Ana Able' }]} />,
    );
    expect(html).toContain('aria-label="Breadcrumb"');
    expect(html).toMatch(/<a [^>]*href="\/people"/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*><span[^>]*>Ana Able/);
  });

  it('links a last step that has a link, because it is the parent and not the page itself', () => {
    const html = renderToStaticMarkup(<Breadcrumbs items={[{ label: 'Jobs', href: '/jobs' }]} />);
    expect(html).toMatch(/<a [^>]*href="\/jobs"/);
    expect(html).not.toContain('aria-current');
  });
});

describe('PageHeader', () => {
  it('has one h1, and draws the trail, subtitle, actions and tabs only when it gets them', () => {
    const bare = renderToStaticMarkup(<PageHeader title="Bills" />);
    expect(bare.match(/<h1/g)).toHaveLength(1);
    expect(bare).not.toContain('<nav');
    expect(bare).not.toContain('<p');
    expect(renderToStaticMarkup(<PageHeader title="Bills" breadcrumbs={[]} />)).toBe(bare);

    const full = renderToStaticMarkup(
      <PageHeader
        title="Reconcile"
        breadcrumbs={[{ label: 'Bank', href: '/bank' }, { label: 'Reconcile' }]}
        subtitle="Type the end date."
        actions={<button type="button">Finish</button>}
        tabs={<div>Tabs</div>}
      />,
    );
    for (const text of ['<nav', 'Type the end date.', 'Finish', 'Tabs']) expect(full).toContain(text);
  });

  it('lets a long subtitle wrap on a phone and cuts it from the sm width up', () => {
    const html = renderToStaticMarkup(<PageHeader title="Bills" subtitle="A long sentence" />);
    expect(html).toMatch(/<p class="[^"]*sm:truncate/);
    expect(html).not.toMatch(/<p class="[^"]*(?<!sm:)truncate/);
  });
});

describe('the apps', () => {
  it.each(APPS)('%s takes both from here and keeps no copy', (app) => {
    for (const name of ['breadcrumbs', 'page-header']) {
      const file = new URL(`../../../apps/${app}/src/components/ui/${name}.tsx`, import.meta.url);
      const source = readFileSync(file, 'utf8');
      expect(source).toContain(`@kitstak/ui/primitives/${name}`);
      expect(source).not.toMatch(/<(nav|header|h1)\b/);
    }
  });
});
