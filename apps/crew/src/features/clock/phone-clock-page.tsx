import 'server-only';
import { Smartphone, UserRoundX } from 'lucide-react';
import { Page, Panel } from '@/components/layout/page';
import { ButtonLink } from '@/components/crew/button-link';
import { Teach } from '@/components/crew/teach';
import { readPhoneClock } from '@/server/domain/phone-clock';
import { pageFor } from '@/server/page';
import { landingPath } from '@/lib/nav';
import { routes } from '@/lib/routes';
import { PhoneClockView } from './phone-clock-view';

/** `/clock` (docs/crew/SPEC.md 6.3): the phone clock for a signed in user linked to a live person. */
export async function PhoneClockPage() {
  const { ctx, can, locked, access } = await pageFor('/clock');
  if (locked) return null;
  if (!can('self')) {
    return (
      <Page title="Phone clock" width="narrow">
        <Panel>
          <Teach
            testId="clock-not-linked"
            icon={UserRoundX}
            title="Your login is not linked to a person yet"
            why="The phone clock is for people on the floor. Ask your supervisor to link your login to your person in Crew, then come back here to clock in."
            actions={<ButtonLink href={landingPath(access.role)}>Go to Crew home</ButtonLink>}
          />
        </Panel>
      </Page>
    );
  }
  const clock = await readPhoneClock(ctx);
  return (
    <Page
      title="Phone clock"
      icon={<Smartphone aria-hidden className="size-6 text-icon" />}
      subtitle="Clock in and out, start and end breaks, from your phone."
      width="narrow"
      actions={
        <ButtonLink href={routes.me()} variant="secondary">
          My time card
        </ButtonLink>
      }
    >
      <PhoneClockView initial={clock} />
    </Page>
  );
}
