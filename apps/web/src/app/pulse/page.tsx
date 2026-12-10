import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { breadcrumbLd, softwareApplicationLd } from '@/lib/seo';
import { ClosingSection } from '@/components/closing/closing-section';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { PageEffects } from '@/components/page-effects';
import { Chapter, TileGrid } from '@/components/product/chapter';
import { Faq } from '@/components/product/cta';
import { PriceBand } from '@/components/product/price-band';
import { ProductHero } from '@/components/product/product-hero';
import { SubNav } from '@/components/product/sub-nav';
import {
  ANSWER_FEATURES,
  CHAPTERS,
  CLOSING,
  COST_FEATURES,
  CSV_FEATURES,
  FAQ,
  FAQ_TITLE,
  HERO,
  HERO_FACTS,
  LOG_FEATURES,
  META,
  PLAN_FEATURES,
  PRICE_INCLUDED,
  PROBLEM_TILES,
  PROFIT_FEATURES,
  PROOF_FEATURES,
  RISK_FEATURES,
  SECTIONS,
} from '@/components/pulse/pulse-content';
import { PulseBundleSection } from '@/components/pulse/pulse-section-bundle';
import { ExplainVisual, JobMathVisual } from '@/components/pulse/pulse-section-math';
import { PulseWordmark } from '@/components/pulse/pulse-visual-parts';
import {
  CostRatesVisual,
  CsvVisual,
  DailyEntryVisual,
  PlanVsActualVisual,
  ProfitByJobVisual,
  PulseHeroVisual,
  PulseStackVisual,
  RiskVisual,
} from '@/components/pulse/pulse-visuals';
import {
  availabilityLabel,
  PULSE_IS_LIVE,
  ROUTES,
  startFreeHref,
  walkthroughHref,
} from '@/components/site-links';

/**
 * The main action. "Start with Pulse" only once the app is open to customers. Until then the page
 * leads with a walkthrough, and the second button jumps to the worked job.
 */
const PRIMARY = PULSE_IS_LIVE
  ? { href: startFreeHref('pulse', 'product'), label: HERO.startLabel }
  : { href: walkthroughHref('pulse'), label: HERO.walkthroughLabel };
const SECONDARY = PULSE_IS_LIVE
  ? { href: walkthroughHref('pulse'), label: HERO.walkthroughLabel }
  : { href: `#${CHAPTERS.answer.id}`, label: HERO.mathLabel };

export const metadata: Metadata = {
  title: META.title,
  description: META.description,
  alternates: { canonical: ROUTES.pulse },
  openGraph: {
    title: META.socialTitle,
    description: META.socialDescription,
    url: META.url,
    siteName: 'KitStak',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: META.socialTitle,
    description: META.socialDescription,
  },
};

/**
 * Structured data that only repeats what is on the page. No offer is listed while Pulse is
 * "Coming soon", because nobody can buy it yet. No rating or review fields: there are no reviews
 * to cite.
 */
const STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'SoftwareApplication',
      '@id': `${META.url}#software`,
      name: HERO.product,
      url: META.url,
      description: META.description,
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web',
      publisher: { '@type': 'Organization', name: 'KitStak', url: 'https://kitstak.com' },
    },
    {
      '@type': 'FAQPage',
      '@id': `${META.url}#faq`,
      mainEntity: FAQ.map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: { '@type': 'Answer', text: item.answer },
      })),
    },
  ],
};

/** JSON for a script tag: `<` is escaped so no string in the copy can close the tag early. */
const STRUCTURED_DATA_JSON = JSON.stringify(STRUCTURED_DATA).replace(/</g, '\\u003c');

/*
 * The screenshot chapters are stacked: copy on top, then the real screen across the page, so it can be
 * read. The rate builder is a narrow dialog, so that chapter keeps the picture beside the copy.
 * The closing band carries the Pulse lockup, so the page ends on its own mark.
 */
export default function PulsePage() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: STRUCTURED_DATA_JSON }} />
      <PageEffects />
      <Header />
      <main id="main">
        <JsonLd
          data={[softwareApplicationLd('pulse'), breadcrumbLd([{ name: 'KitStak Pulse', path: '/pulse' }])]}
        />
        <ProductHero
          product={HERO.product}
          app="pulse"
          lines={HERO.lines}
          lead={HERO.lead}
          primary={PRIMARY}
          secondary={SECONDARY}
          visual={<PulseHeroVisual />}
          badge={availabilityLabel('pulse') ?? undefined}
          layout="stacked"
          facts={HERO_FACTS}
          phoneFacts={2}
        />
        <SubNav current="pulse" sections={SECTIONS} cta={PRIMARY} />

        <Chapter {...CHAPTERS.problem}>
          <TileGrid tiles={PROBLEM_TILES} />
        </Chapter>

        <Chapter {...CHAPTERS.answer} features={ANSWER_FEATURES} visual={<JobMathVisual />} tone="sunken" />

        <Chapter {...CHAPTERS.profit} features={PROFIT_FEATURES} visual={<ProfitByJobVisual />} isStacked />

        {/* The one thing a spreadsheet cannot do comes straight after the first profit screens. */}
        <Chapter
          {...CHAPTERS.risk}
          features={RISK_FEATURES}
          visual={<RiskVisual onBrand />}
          tone="brand"
          isStacked
        />

        <Chapter
          {...CHAPTERS.proof}
          features={PROOF_FEATURES}
          visual={<ExplainVisual />}
          tone="sunken"
          isFlipped
        />

        <Chapter {...CHAPTERS.log} features={LOG_FEATURES} visual={<DailyEntryVisual />} isStacked />

        <Chapter
          {...CHAPTERS.plan}
          features={PLAN_FEATURES}
          visual={<PlanVsActualVisual />}
          tone="sunken"
          isStacked
        />

        <Chapter {...CHAPTERS.costs} features={COST_FEATURES} visual={<CostRatesVisual />} />

        <Chapter {...CHAPTERS.csv} features={CSV_FEATURES} visual={<CsvVisual />} tone="sunken" isStacked />

        {/* The links to the other apps live in the bundle band, the way the sibling pages sell the stack. */}
        <PulseBundleSection visual={<PulseStackVisual />} />

        <PriceBand product="pulse" included={PRICE_INCLUDED} />
        <Faq items={FAQ} title={FAQ_TITLE} />
        <ClosingSection
          title={CLOSING.title}
          startHref={PRIMARY.href}
          startLabel={PRIMARY.label}
          note={CLOSING.note}
          logo={<PulseWordmark height={40} tone="inverse" />}
        />
      </main>
      <Footer />
    </>
  );
}
