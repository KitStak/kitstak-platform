import 'server-only';
import { Suspense } from 'react';
import { BadgeCheck } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { readSkillsPage } from '@/server/domain/skills-reads';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { SkillsView } from './skills-view';

/** `/skills` (docs/crew/SPEC.md 6.1): the matrix, Ending soon, certification types, the skills list and what jobs need. */
export async function SkillsPage({
  siteId,
  tab,
  add,
}: {
  readonly siteId: string | null;
  readonly tab: string | null;
  readonly add: boolean;
}) {
  const { ctx, can, locked, access } = await pageFor(routes.skills());
  if (locked) return null;
  if (!can('crew:read')) return <BlockedPage title="Skills" role={access.role} />;
  const data = await readSkillsPage(ctx, { siteId });
  return (
    <Page
      title="Skills"
      icon={<BadgeCheck aria-hidden className="size-6 text-icon" />}
      subtitle="Who holds which card and who can do which work. The schedule checks it every time someone is put on a shift."
      actions={
        can('import:run') ? (
          <span className="flex gap-2">
            <ButtonLink href={routes.importCenter()} variant="secondary">
              Import
            </ButtonLink>
            {can('export:run') ? (
              <ButtonLink href={routes.exportCenter()} variant="ghost">
                Export
              </ButtonLink>
            ) : null}
          </span>
        ) : null
      }
    >
      <Suspense>
        <SkillsView data={data} tab={tab} adding={add} />
      </Suspense>
    </Page>
  );
}
