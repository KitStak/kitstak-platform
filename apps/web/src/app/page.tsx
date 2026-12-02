import type { Metadata } from 'next';
import { ClosingSection } from '@/components/closing/closing-section';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { Hero } from '@/components/hero/hero';
import { HomeSections } from '@/components/home/home-sections';

/** Title, description and social tags come from the root layout. The home page adds its canonical. */
export const metadata: Metadata = { alternates: { canonical: '/' } };

export default function HomePage() {
  return (
    <>
      <Header />
      <main id="main">
        <Hero />
        <HomeSections />
        <ClosingSection title="Try KitStak free for 14 days" />
      </main>
      <Footer />
    </>
  );
}
