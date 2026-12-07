import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { breadcrumbLd } from '@/lib/seo';
import Link from 'next/link';
import { ClosingSection } from '@/components/closing/closing-section';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { AppShot } from '@/components/product/app-shot';
import { PROJECTS_SHOTS } from '@/components/projects/projects-shots';
import { PageEffects } from '@/components/page-effects';
import { Faq, FounderBand } from '@/components/product/cta';
import type { FaqItem } from '@/components/product/cta';
import { SubNav } from '@/components/product/sub-nav';
import type { SubNavSection } from '@/components/product/sub-nav';
import { ComingSoon } from '@/components/products/coming-soon';
import { Compare, Lineup, StackHero, StartSteps } from '@/components/products/products-sections';
import { BundleCalculator } from '@/components/stak/bundle-calculator';
import { COMING_SOON_APPS, ROUTES, announcedName, comingSoonNames, comingSoonSentence, isAppLive } from '@/components/site-links';
import { BUNDLE_RULE, TRIAL_LENGTH, WMS_ORDERS_INCLUDED, YEARLY_OFF, extraPrice, priceInWords } from '@/lib/pricing';

/** Crew and Ledger before launch have planned prices. Said once, the same way, in every answer that prices them. */
const PLANNED_PRICES =
  COMING_SOON_APPS.length === 0
    ? ''
    : `${comingSoonSentence().trim()} ${COMING_SOON_APPS.map((id) => `${announcedName(id)} is planned at ${priceInWords(id)}`).join(' and ')}, and you cannot buy ${COMING_SOON_APPS.length === 1 ? 'it' : 'either'} yet.`;
import styles from './products.module.css';

export const metadata: Metadata = {
  title: 'KitStak products - CRM, WMS, Projects, Pulse, Crew and Ledger, stacked to save',
  description:
    'Compare KitStak CRM, WMS, Projects, Pulse, Crew and Ledger, see what you get when you run them together, and price your stack.',
  alternates: { canonical: '/products' },
  openGraph: {
    title: 'KitStak products',
    description: 'A CRM, a WMS, Projects, Pulse, Crew and Ledger on one stack.',
    url: 'https://kitstak.com/products',
    siteName: 'KitStak',
    type: 'website',
  },
};

const SECTIONS: readonly SubNavSection[] = [
  { id: 'lineup', label: 'Products' },
  ...(COMING_SOON_APPS.length > 0 ? [{ id: 'coming-soon', label: 'Coming soon' }] : []),
  { id: 'together', label: 'Better stacked' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'start', label: 'Getting started' },
  { id: 'faq', label: 'FAQ' },
];

/** Added to the answers about starting while nobody can open Pulse yet. */
const PULSE_SOON = isAppLive('pulse')
  ? ''
  : ' Pulse is coming soon. For Pulse, book a walkthrough and we will show it to you.';

const FAQ: readonly FaqItem[] = [
  ...(COMING_SOON_APPS.length === 0
    ? []
    : [
        {
          question: `When can I get ${comingSoonNames()}?`,
          answer: `${COMING_SOON_APPS.length === 1 ? 'It is' : 'Both are'} coming soon. Open the page and ask to be told when it is ready, and we will email you once, when you can start. When an app opens, it counts toward the bundle like every other app.`,
        },
      ]),
  {
    question: 'Can I start with one product and add the others later?',
    answer: `Yes. Each product is licensed on its own. When you add a second one, your organization, your team and your customer list are already there, and the bundle price applies to every product from then on.${PULSE_SOON}`,
  },
  {
    question: 'What do the products share?',
    answer:
      'One sign-in, one launcher, one organization with its members, and one customer list. A CRM account can be linked to the customer your warehouse ships for, which puts on-hand stock and open shipment orders on the account page. A Projects task can be linked to a CRM deal or account, a customer, or a WMS order, work order, receipt or count, and shows where that record stands now. Pulse uses the same sign-in. It pulls in won deals from the CRM, work orders and finished kits from the WMS, and logged time from Projects. Each one keeps a link back to its source. Crew and Ledger use the same sign-in. Crew sends approved hours to Pulse. Ledger turns WMS bill lines into invoices for the same customers.',
  },
  {
    question: 'How is each product priced?',
    answer: `Apps priced per user have Starter, Team and Business tiers, and a price for each extra user. The CRM is ${priceInWords('crm')}, then ${extraPrice('crm')}. Projects is the same. Pulse is ${priceInWords('pulse')}, then ${extraPrice('pulse')}. Ledger is the same. Crew is ${priceInWords('crew')}, then ${extraPrice('crew')}. The WMS is ${priceInWords('wms')}. ${WMS_ORDERS_INCLUDED}. ${BUNDLE_RULE} Pay yearly and you save ${YEARLY_OFF} more. Every plan starts free: ${TRIAL_LENGTH}. No card is needed. The calculator on this page shows the math. ${PLANNED_PRICES}`,
  },
  {
    question: 'Do I have to talk to someone to get started?',
    answer: `No. The setup wizard asks a few questions and builds a plan, and you create your own account at the end. Your free trial starts right away. If you would rather be walked through it, the founder will do that with you.${PULSE_SOON}`,
  },
  {
    question: 'Can I get help moving our data in?',
    answer:
      'The CRM and the WMS import spreadsheets, and the setup plan points you at the right importer. Projects starts from templates that come with their tasks and dates. Pulse takes CSV files for every kind of data it holds, and checks each file before anything is saved. For larger moves, book time with the founder and plan it together.',
  },
];

export default function ProductsPage() {
  return (
    <>
      <PageEffects />
      <Header />
      <main id="main">
        <JsonLd data={breadcrumbLd([{ name: 'Products', path: '/products' }])} />
        <StackHero />
        <SubNav current="products" sections={SECTIONS} />
        <Lineup />
        <ComingSoon />
        <Compare
          visual={
            <AppShot app="projects" product="KitStak Projects" slot={PROJECTS_SHOTS.stack} />
          }
        />

        <section id="pricing" className="section" aria-labelledby="pricing-heading">
          <span id="bundle" className={styles.anchor} />
          <div className="container">
            <h2 id="pricing-heading" className="h2" data-reveal>
              Bundle and save.
            </h2>
            <p className="lead" data-reveal style={{ '--reveal-delay': 100 } as React.CSSProperties}>
              Switch the apps on, set the size of your team, and see the price. Then start your free trial
              with that plan.{' '}
              <Link href={ROUTES.pricing} className="text-link">
                See how billing works
              </Link>
            </p>
            <div className={styles.calc} data-reveal>
              <BundleCalculator source="pricing" />
            </div>
          </div>
        </section>

        <StartSteps />
        <Faq items={FAQ} />
        <FounderBand
          title="Rather be walked through it?"
          body="Book twenty minutes with the founder. Bring your current tools and your questions, and leave with a setup plan and a straight answer on fit."
        />
        <ClosingSection />
      </main>
      <Footer />
    </>
  );
}
