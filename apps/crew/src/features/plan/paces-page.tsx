import 'server-only';
import { Gauge } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { readPacesPage } from '@/server/domain/plan';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { PacesView } from './paces-view';

/** `/plan/paces` (docs/crew/SPEC.md 6.1): typed paces for warehouse work by site and activity, with dates. */
export async function PacesPage() {
  const { ctx, can, locked, access } = await pageFor(routes.planPaces());
  if (locked) return null;
  if (!can('plan:read')) return <BlockedPage title="Target paces" role={access.role} />;
  const data = await readPacesPage(ctx);
  return (
    <Page
      title="Target paces"
      icon={<Gauge aria-hidden className="size-6 text-icon" />}
      subtitle="How much one person does in one hour, for each kind of work. The plan divides the work by the pace to get hours."
      actions={
        <ButtonLink href={routes.plan()} variant="secondary">
          Back to the plan
        </ButtonLink>
      }
    >
      <PacesView data={data} allSites={access.role !== 'supervisor' || access.siteIds === null} />
    </Page>
  );
}
