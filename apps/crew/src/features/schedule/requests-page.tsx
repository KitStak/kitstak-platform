import 'server-only';
import { Inbox } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { BlockedPage } from '@/features/people/blocked';
import { listShiftRequests } from '@/server/domain/shift-requests';
import { pageFor } from '@/server/page';
import { RequestsView } from './requests-view';

/** `/schedule/requests` (docs/crew/SPEC.md 6.1): pickups, swaps and drops waiting, with the warnings each would cause. */
export async function RequestsPage() {
  const { ctx, can, locked, access } = await pageFor('/schedule/requests');
  if (locked) return null;
  if (!can('request:decide')) return <BlockedPage title="Shift requests" role={access.role} />;
  const requests = await listShiftRequests(ctx);
  return (
    <Page title="Shift requests" icon={<Inbox aria-hidden className="size-6 text-icon" />} subtitle="People ask to pick up, swap or drop shifts from My work. You decide here. A request ends on its own when its shift starts.">
      <RequestsView pending={requests.pending} recent={requests.recent} />
    </Page>
  );
}
