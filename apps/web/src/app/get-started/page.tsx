import type { Metadata } from 'next';
import { SITE_CARD } from '@/lib/og-image';
import { Suspense } from 'react';
import { isAppLive } from '@/components/site-links';
import { StakWizard } from '@/components/wizard/stak-wizard';

/** An app is named as a choice only once it is open, because the wizard will not take it before. */
const CHOICES = [
  'the CRM',
  'the WMS',
  'Projects',
  ...(isAppLive('pulse') ? ['Pulse'] : []),
  ...(isAppLive('crew') ? ['Crew'] : []),
  ...(isAppLive('ledger') ? ['Ledger'] : []),
].join(', ');

const DESCRIPTION = `Pick any mix of ${CHOICES}. Get a price and a setup plan, then start your free trial. It takes about five minutes.`;

export const metadata: Metadata = {
  title: 'Set up your Stak - KitStak',
  description: DESCRIPTION,
  alternates: { canonical: '/get-started' },
  openGraph: {
    title: 'Set up your Stak',
    description: DESCRIPTION,
    url: '/get-started',
    images: [SITE_CARD],
  },
};

export default function GetStartedPage() {
  return (
    // The wizard reads the step and any prefill from the query string, which needs a boundary.
    <Suspense fallback={null}>
      <StakWizard />
    </Suspense>
  );
}
