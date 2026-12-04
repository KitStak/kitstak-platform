import type { Metadata } from 'next';
import Link from 'next/link';
import { DocsSearch } from '@/components/docs/docs-search';
import styles from '@/components/docs/docs.module.css';
import { Footer } from '@/components/footer';
import { Header } from '@/components/header';
import { JsonLd } from '@/components/json-ld';
import { allDocPages, docApps } from '@/lib/docs/docs';
import { absoluteUrl, breadcrumbLd } from '@/lib/seo';

const DESCRIPTION =
  'Guides for KitStak WMS, CRM, Projects, Pulse, Crew and Ledger: setup, daily work, billing and admin.';

export const metadata: Metadata = {
  title: 'KitStak docs - guides for the WMS, CRM, Projects, Pulse, Crew and Ledger',
  description: DESCRIPTION,
  alternates: { canonical: '/docs' },
  openGraph: { title: 'KitStak docs', description: DESCRIPTION, url: '/docs' },
};

export default function DocsHome() {
  const apps = docApps();
  const total = allDocPages().length;
  return (
    <>
      <Header />
      <main id="main">
        <JsonLd
          data={[
            breadcrumbLd([{ name: 'Docs', path: '/docs' }]),
            {
              '@context': 'https://schema.org',
              '@type': 'CollectionPage',
              name: 'KitStak docs',
              description: DESCRIPTION,
              url: absoluteUrl('/docs'),
              hasPart: apps.map((a) => ({
                '@type': 'CollectionPage',
                name: `${a.title} docs`,
                url: absoluteUrl(a.path),
              })),
            },
          ]}
        />
        <section className={styles.hero} aria-labelledby="docs-heading">
          <div className="container">
            <h1 id="docs-heading" className={styles.heroTitle}>
              Documentation
            </h1>
            <p className={styles.heroLead}>
              {total} guides, written from the screens. Search, or open an app.
            </p>
            <div className={styles.heroSearch}>
              <DocsSearch large />
            </div>
          </div>
        </section>
        <section className="section" aria-label="Docs by app">
          <div className="container">
            <ul className={styles.apps}>
              {apps.map((app) => (
                <li key={app.id}>
                  <div className={styles.appCard}>
                    <h2 className={styles.appCardTitle}>
                      <Link href={app.path}>{app.title}</Link>
                    </h2>
                    <p className={styles.appCardDesc}>{app.description}</p>
                    <p className={styles.appCardMeta}>
                      {app.pages.length} guides in {app.sections.length} sections
                    </p>
                    <ul className={styles.appCardLinks}>
                      {app.sections.slice(0, 6).map((section) => (
                        <li key={section.title}>
                          <Link href={section.pages[0]?.path ?? app.path}>{section.title}</Link>
                        </li>
                      ))}
                    </ul>
                    <p className={styles.appCardMore}>
                      <Link href={app.path} className="text-link">
                        {app.title} guides
                      </Link>
                    </p>
                  </div>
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
