/**
 * The note under the Jobs list (F-18): program jobs are not in the list, so the note names each
 * tracked program and links its job. Before, it only said "1 program is tracked under Programs."
 * and a tracked program's job (J-1003) could not be found from Jobs.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/charts/charts.css', () => ({}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/jobs',
  useSearchParams: () => new URLSearchParams(),
}));

const { TrackedProgramsNote } = await import('./jobs-view');

describe('the tracked programs note under the Jobs list', () => {
  it('names the program and links the job that holds it', () => {
    const html = renderToStaticMarkup(
      <TrackedProgramsNote count={1} jobs={[{ key: 'BTGC2', jobNumber: 'J-1003' }]} />,
    );
    expect(html).toContain('1 program is tracked under');
    expect(html).toContain('href="/programs/BTGC2"');
    expect(html).toContain('href="/jobs/J-1003?view=job"');
    expect(html).toContain('J-1003');
  });

  it('says nothing when no program is tracked', () => {
    expect(renderToStaticMarkup(<TrackedProgramsNote count={0} jobs={[]} />)).toBe('');
  });
});
