import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { breadcrumbLd } from '@/lib/seo';
import Link from 'next/link';
import { Suspense } from 'react';
import { ContactForm } from '@/components/contact/contact-form';
import styles from '@/components/contact/contact.module.css';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { DEMO_LABEL, PRICING_LINK_LABEL, ROUTES, START_LABEL, startFreeHref } from '@/components/site-links';

export const metadata: Metadata = {
  title: 'Book a demo - KitStak',
  description: 'Book a demo of KitStak WMS, CRM, Projects or Pulse, or ask about pricing.',
  alternates: { canonical: '/contact' },
};

const PATHS = [
  {
    title: 'Start a trial',
    body: 'Create an account and pick the apps.',
    href: startFreeHref(),
    label: START_LABEL,
  },
  {
    title: 'Pricing',
    body: 'See the price for the CRM, the WMS, Projects, Pulse or a mix.',
    href: ROUTES.pricing,
    label: PRICING_LINK_LABEL,
  },
  {
    title: 'Documentation',
    body: 'Read the guides before the call.',
    href: ROUTES.docs,
    label: 'Documentation',
  },
] as const;

export default function ContactPage() {
  return (
    <>
      <Header />
      <main id="main">
        <JsonLd data={breadcrumbLd([{ name: 'Contact', path: '/contact' }])} />
        <section id="top" className={styles.hero} aria-labelledby="contact-heading">
          <div className={`container ${styles.heroInner}`}>
            <div className={styles.heroCopy}>
              <h1 id="contact-heading" className={styles.title}>
                {DEMO_LABEL}
              </h1>
              <p className={styles.lead}>
                Tell us about the warehouse, the clients and the billing, and we will show KitStak against that work.
              </p>
              <ul className={styles.promises}>
                <li>A call about your operation</li>
                <li>A look at whether the products fit</li>
                <li>A setup plan you can follow after the call</li>
              </ul>
            </div>
            <div className={styles.formCard}>
              <Suspense fallback={<div className={styles.formFallback} />}>
                <ContactForm />
              </Suspense>
            </div>
          </div>
        </section>

        <section className="section" aria-labelledby="paths-heading">
          <div className="container">
            <h2 id="paths-heading" className="h2" data-reveal>
              Other ways to reach us
            </h2>
            <ul className={styles.paths}>
              {PATHS.map((path, i) => (
                <li key={path.title} data-reveal style={{ '--reveal-delay': 80 * i } as React.CSSProperties}>
                  <h3>{path.title}</h3>
                  <p>{path.body}</p>
                  <Link href={path.href} className="text-link">
                    {path.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
