import type { Metadata } from 'next';
import Link from 'next/link';
import styles from '@/components/articles/articles.module.css';
import { ClosingSection } from '@/components/closing/closing-section';
import { TEAM1 } from '@/components/customers/team1-content';
import story from '@/components/customers/customers.module.css';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { JsonLd } from '@/components/json-ld';
import { ROUTES } from '@/components/site-links';
import { breadcrumbLd } from '@/lib/seo';

const DESCRIPTION = 'How Team 1, a fulfillment and supplier-services company, runs on KitStak.';

export const metadata: Metadata = {
  title: 'KitStak customer stories',
  description: DESCRIPTION,
  alternates: { canonical: ROUTES.customers },
  openGraph: { title: 'KitStak customers', description: DESCRIPTION, url: ROUTES.customers },
};

export default function CustomersPage() {
  return (
    <>
      <Header />
      <main id="main">
        <JsonLd data={breadcrumbLd([{ name: 'Customers', path: ROUTES.customers }])} />
        <section className={styles.hero} aria-labelledby="customers-heading">
          <div className="container">
            <h1 id="customers-heading" className={styles.heroTitle}>
              Customer stories
            </h1>
            <p className={styles.heroLead}>{DESCRIPTION}</p>
          </div>
        </section>
        <section className="section" aria-label="Customer stories">
          <div className="container">
            <Link href={ROUTES.team1} className={story.storyCard}>
              <div>
                <span className={styles.cardCategory}>{TEAM1.industry}</span>
                <h2 className={story.storyCardTitle}>Team 1: fulfillment and supplier services</h2>
                <p className={story.storyCardBody}>
                  “{TEAM1.shortQuote}” {TEAM1.person.name}, {TEAM1.person.title}.
                </p>
                <p className={story.storyCardBody}>
                  <span className="text-link">Read the story</span>
                </p>
                <p className={story.disclosure}>{TEAM1.disclosure}</p>
              </div>
            </Link>
          </div>
        </section>
        <ClosingSection title="Try KitStak free for 14 days" />
      </main>
      <Footer />
    </>
  );
}
