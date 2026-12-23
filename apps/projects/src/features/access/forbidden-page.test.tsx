import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

const { ForbiddenPage } = await import('./forbidden-page');

describe('ForbiddenPage', () => {
  it.each(['project', 'program', 'task'] as const)('shows the shared 403 screen for a %s', (what) => {
    const html = renderToStaticMarkup(<ForbiddenPage what={what} />);
    expect(html).toContain('Error 403');
    expect(html).toContain('aria-label="Access denied"');
    expect(html).toContain('data-testid="page-forbidden"');
    expect(html).toContain(`You don’t have access to this ${what}`);
    expect(html).toContain('href="/"');
  });
});
