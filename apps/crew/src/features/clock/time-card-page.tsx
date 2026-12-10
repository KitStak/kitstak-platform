import 'server-only';
import { Clock3 } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { BlockedPage } from '@/features/people/blocked';
import { DomainError } from '@/server/errors';
import { readTimeCard } from '@/server/domain/time-card-view';
import { pageFor } from '@/server/page';
import { routes } from '@/lib/routes';
import { TimeCard } from './time-card';

/** `/time/[personId]?week=` (docs/crew/SPEC.md 6.1): one person's week of punches and hours, read only. */
export async function TimeCardPage({
  personId,
  week,
}: {
  readonly personId: string;
  readonly week: string | null;
}) {
  const { ctx, locked, access } = await pageFor(routes.timePerson(personId, week ?? undefined));
  if (locked) return null;
  let card;
  try {
    card = await readTimeCard(ctx, personId, week);
  } catch (error) {
    if (error instanceof DomainError && (error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND'))
      return <BlockedPage title="Time card" role={access.role} />;
    throw error;
  }
  return (
    <Page
      title={card.person.name}
      icon={<Clock3 aria-hidden className="size-6 text-icon" />}
      subtitle={`Time card · ${card.person.number} · ${card.person.siteName}`}
      actions={
        card.self ? (
          <ButtonLink href={routes.clock()} variant="secondary">
            Phone clock
          </ButtonLink>
        ) : (
          <ButtonLink href={routes.person(card.person.id)} variant="secondary">
            Open person
          </ButtonLink>
        )
      }
    >
      <TimeCard card={card} weekHref={(next) => routes.timePerson(card.person.id, next)} />
    </Page>
  );
}
