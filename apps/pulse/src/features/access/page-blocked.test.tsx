import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const { PageBlocked } = await import('./page-blocked');

describe('PageBlocked', () => {
  it('shows the 403 screen every KitStak app shows, naming the role and the page', () => {
    const html = renderToStaticMarkup(<PageBlocked title="Reports" role="viewer" />);
    expect(html).toContain('Error 403');
    expect(html).toContain('aria-label="Access denied"');
    expect(html).toContain('data-testid="page-blocked"');
    expect(html).toContain('This page is not part of your role');
    expect(html).toContain('Reports is not part of it');
    expect(html).toMatch(/<a [^>]*href="\//);
  });
});
