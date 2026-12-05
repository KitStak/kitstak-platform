import type { Metadata } from 'next';
import { ClosingSection } from '@/components/closing/closing-section';
import { Team1Band } from '@/components/customers/team1-band';
import { FlowSection } from '@/components/flow/flow-section';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { Hero } from '@/components/hero/hero';
import { ProofStrip } from '@/components/home/proof-strip';
import { ResourcesRow } from '@/components/home/resources-row';
import { SolutionsGrid } from '@/components/home/solutions-grid';
import { LicensingSection } from '@/components/licensing/licensing-section';
import { PageEffects } from '@/components/page-effects';
import { ComingSoon } from '@/components/products/coming-soon';
import { AppTour } from '@/components/tour/app-tour';

/** Title, description and social tags come from the root layout. The home page adds its canonical. */
export const metadata: Metadata = { alternates: { canonical: '/' } };

/**
 * The home page, in the order a buyer asks: what is it, what are the apps, is it for a business
 * like mine, how do they connect, who uses it, where do I learn more, what does it cost, start.
 * Each app's full story lives on its own page; the app tour links there.
 */
export default function HomePage() {
  return (
    <>
      <PageEffects />
      <Header />
      <main id="main">
        <Hero />
        <ProofStrip />
        <AppTour />
        <SolutionsGrid />
        <FlowSection />
        <ComingSoon title="Two more bars on the way." />
        <Team1Band />
        <LicensingSection />
        <ResourcesRow />
        <ClosingSection />
      </main>
      <Footer />
    </>
  );
}
