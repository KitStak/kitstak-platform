import type { Metadata } from 'next';
import { SITE_CARD } from '@/lib/og-image';
import { LEGAL_UPDATED, TERMS_INTRO, TERMS_SECTIONS } from '@/components/legal/legal-content';
import { LegalPage } from '@/components/legal/legal-page';
import { ROUTES } from '@/components/site-links';

const DESCRIPTION =
  'The KitStak terms of service, with the billing rules in plain words: the free trial, renewal, plan changes, canceling, refunds and tax.';

export const metadata: Metadata = {
  title: 'Terms of service - KitStak',
  description: DESCRIPTION,
  alternates: { canonical: '/terms' },
  openGraph: {
    title: 'KitStak terms of service',
    description: DESCRIPTION,
    url: '/terms',
    images: [SITE_CARD],
  },
};

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of service"
      updated={LEGAL_UPDATED}
      intro={TERMS_INTRO}
      sections={TERMS_SECTIONS}
      other={{ href: ROUTES.privacy, label: 'Privacy policy' }}
    />
  );
}
