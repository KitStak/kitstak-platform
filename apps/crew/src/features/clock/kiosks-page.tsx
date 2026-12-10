import 'server-only';
import { Tablet } from 'lucide-react';
import { Page } from '@/components/layout/page';
import { BlockedPage } from '@/features/people/blocked';
import { listDevices, readPhoneClockSettings } from '@/server/domain/kiosk-devices';
import { listSitesWithAreas } from '@/server/domain/sites';
import { appUrl } from '@/server/env';
import { pageFor } from '@/server/page';
import { DevicesPanel, PhoneClockPanel } from './kiosks-view';

/** `/settings/kiosks` (docs/crew/SPEC.md 6.1): time clock device links, and the phone clock with its fence. */
export async function KiosksPage() {
  const { ctx, can, locked, access } = await pageFor('/settings/kiosks');
  if (locked) return null;
  if (!can('kiosk:manage')) return <BlockedPage title="Time clocks" role={access.role} />;
  const [devices, sites, phone] = await Promise.all([
    listDevices(ctx),
    listSitesWithAreas(ctx),
    readPhoneClockSettings(ctx),
  ]);
  return (
    <Page
      title="Time clocks"
      icon={<Tablet aria-hidden className="size-6 text-icon" />}
      subtitle="Any tablet becomes a time clock at the door. People can also clock in from their phone."
    >
      <div className="flex flex-col gap-4">
        <DevicesPanel
          devices={devices}
          sites={sites.map((site) => ({ value: site.id, label: site.name }))}
          origin={appUrl()}
        />
        <PhoneClockPanel initial={phone} />
      </div>
    </Page>
  );
}
