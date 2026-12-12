/**
 * A linked record on Connected apps (CR-4, F-127): a Projects link's "Count its time" and unlink
 * are link writes, so they show only while Projects is at full access. View only and locked show
 * the link read only. A link to another app keeps its unlink. The server refuses the same writes
 * (`job-link-change-sibling.db.test.ts`).
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { LinkTargetType } from '@/lib/constants';
import type { LinkedJobDTO } from './types';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/settings/integrations',
  useSearchParams: () => new URLSearchParams(),
}));

const { LinkRow } = await import('./connected-apps');
const { TooltipProvider } = await import('@/components/ui/tooltip');

const link = (targetType: LinkTargetType): LinkedJobDTO => ({
  linkId: '00000000-0000-4000-8000-0000000000c1',
  jobId: '00000000-0000-4000-8000-0000000000c2',
  jobNumber: 'J-1001',
  jobName: 'Kitting',
  targetType,
  targetId: '00000000-0000-4000-8000-0000000000c3',
  importsTime: true,
  title: 'Spring launch',
  status: 'Active',
  path: null,
});

const row = (targetType: LinkTargetType, appFull: boolean, canManage = true) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <LinkRow
        link={link(targetType)}
        live={undefined}
        loading={false}
        appUrl={null}
        canManage={canManage}
        appFull={appFull}
        onRemove={() => undefined}
        onImportsTime={() => undefined}
      />
    </TooltipProvider>,
  );

describe('a linked record on Connected apps', () => {
  it('offers Count its time and unlink on a project while Projects is at full access', () => {
    const html = row('pm_project', true);
    expect(html).toContain('data-testid="imports-time"');
    expect(html).toContain('data-testid="unlink"');
  });

  it('shows a project or a task read only while Projects is view only or locked', () => {
    for (const type of ['pm_project', 'pm_task'] as const) {
      const html = row(type, false);
      expect(html).toContain('Spring launch');
      expect(html).not.toContain('data-testid="imports-time"');
      expect(html).not.toContain('data-testid="unlink"');
    }
  });

  it('keeps the unlink of a record in another app', () => {
    expect(row('crm_deal', false)).toContain('data-testid="unlink"');
  });

  it('offers no unlink to someone who cannot manage jobs', () => {
    const html = row('pm_project', true, false);
    expect(html).not.toContain('data-testid="unlink"');
    expect(html).toContain('data-testid="imports-time"');
  });
});
