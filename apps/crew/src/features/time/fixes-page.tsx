import 'server-only';
import { Wrench } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { readFixes } from '@/server/domain/time-fixes';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { FixesView } from './fixes-view';

/** `/time/fixes` (docs/crew/SPEC.md 6.1): every open "Needs a fix" across sites and weeks, fix in place. */
export async function FixesPage({
  siteId,
  kind,
}: {
  readonly siteId: string | null;
  readonly kind: string | null;
}) {
  const { ctx, can, locked, access } = await pageFor(routes.timeFixes());
  if (locked) return null;
  if (!can('punch:edit')) return <BlockedPage title="Needs a fix" role={access.role} />;
  const filterKind = kind === 'blocking' || kind === 'warning' ? kind : null;
  const fixes = await readFixes(ctx, { siteId, kind: filterKind });
  return (
    <Page
      title="Needs a fix"
      icon={<Wrench aria-hidden className="size-6 text-icon" />}
      subtitle="Every time card that needs a look. Missing punches are never guessed: you add them with a reason."
      actions={
        <ButtonLink href={routes.time()} variant="secondary">
          Timesheets
        </ButtonLink>
      }
    >
      <FixesView fixes={fixes} siteId={siteId} kind={filterKind} />
    </Page>
  );
}
