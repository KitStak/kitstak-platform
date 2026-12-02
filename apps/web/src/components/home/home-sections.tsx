import Link from 'next/link';
import { listPrice, monthlyTerms } from '@/lib/pricing';
import { AppIcon } from '../app-icon';
import { TEAM1 } from '../customers/team1-content';
import { PRODUCT_IDS, PRODUCT_ROUTE, ROUTES, PRICING_LINK_LABEL } from '../site-links';
import type { ProductId } from '../site-links';
import styles from './home-sections.module.css';

const CLAIMS: readonly { readonly title: string; readonly body: string }[] = [
  {
    title: 'Customers and sales',
    body: 'Accounts, deals and follow-ups stay with the work they start.',
  },
  {
    title: 'Inventory and orders',
    body: 'Receiving, stock, picks and shipments stay with the same customer.',
  },
  {
    title: 'Invoices and the books',
    body: 'Job profit, invoices and month-end close use the orders already in the system.',
  },
];

const PRODUCTS: readonly {
  readonly id: ProductId;
  readonly title: string;
  readonly body: string;
}[] = [
  {
    id: 'wms',
    title: 'Inventory and orders',
    body: 'KitStak WMS runs receiving, locations, picks, packing, shipping and returns.',
  },
  {
    id: 'crm',
    title: 'Customers and sales',
    body: 'KitStak CRM keeps accounts, deals and follow-ups.',
  },
  {
    id: 'projects',
    title: 'Projects',
    body: 'KitStak Projects holds tasks and timelines for client work.',
  },
  {
    id: 'pulse',
    title: 'Profit by job and client',
    body: 'KitStak Pulse shows what a job and a client earned after labor, materials and other costs.',
  },
  {
    id: 'crew',
    title: 'Schedules and time clock',
    body: 'Schedules, time clock and labor planning for the floor.',
  },
  {
    id: 'ledger',
    title: 'Invoices and month-end close',
    body: 'Invoices, collections, bills and month-end close.',
  },
];

const NAMES: Readonly<Record<ProductId, string>> = {
  crm: 'KitStak CRM',
  wms: 'KitStak WMS',
  projects: 'KitStak Projects',
  pulse: 'KitStak Pulse',
  crew: 'KitStak Crew',
  ledger: 'KitStak Ledger',
};

/** One real customer. Add another entry here when there is another story to tell. */
const STORIES = [
  {
    id: 'team-1',
    title: 'How Team 1 runs on KitStak',
    quote: TEAM1.shortQuote,
    cite: `${TEAM1.person.name}, ${TEAM1.person.title}`,
    disclosure: TEAM1.disclosure,
    href: ROUTES.team1,
    link: 'Team 1: fulfillment and supplier services',
  },
] as const;

/** The home page under the hero: three claims, six products, the customer, and prices. */
export function HomeSections() {
  return (
    <>
      <section className="section" aria-labelledby="problem-heading">
        <div className="container">
          <h2 id="problem-heading">Customers, inventory and the books in one system</h2>
          <div className={styles.claims}>
            <div className={styles.claimList}>
              {CLAIMS.map((claim) => (
                <div key={claim.title} className={styles.claim}>
                  <h3>{claim.title}</h3>
                  <p>{claim.body}</p>
                </div>
              ))}
            </div>
            <figure className={styles.frame}>
              <img
                src="/pulse/shots/home-desktop-light-1200.webp"
                alt="Sample KitStak Pulse home for this month, with profit and jobs that need attention"
                width={1200}
                height={925}
              />
              <figcaption>Sample data. Home in KitStak Pulse.</figcaption>
            </figure>
          </div>
        </div>
      </section>

      <section className={`section ${styles.sunken}`} aria-labelledby="products-heading">
        <div className="container">
          <h2 id="products-heading">What each product does</h2>
          <ul className={styles.cards}>
            {PRODUCTS.map((product) => (
              <li key={product.id}>
                <Link href={PRODUCT_ROUTE[product.id]} className={styles.card}>
                  <AppIcon app={product.id} size={44} />
                  <h3>{product.title}</h3>
                  <p>{product.body}</p>
                  <span>{NAMES[product.id]}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="section" aria-labelledby="customers-heading">
        <div className="container">
          <h2 id="customers-heading">Customer stories</h2>
          <ul className={styles.stories}>
            {STORIES.map((story) => (
              <li key={story.id}>
                <article className={styles.story}>
                  <h3>{story.title}</h3>
                  <blockquote>
                    <p>“{story.quote}”</p>
                  </blockquote>
                  <p className={styles.cite}>{story.cite}</p>
                  <p>{story.disclosure}</p>
                  <p>
                    <Link href={story.href}>{story.link}</Link>
                  </p>
                </article>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className={`section ${styles.sunken}`} aria-labelledby="pricing-heading">
        <div className="container">
          <h2 id="pricing-heading">Pricing by product</h2>
          <ul className={styles.prices}>
            {PRODUCT_IDS.map((id) => (
              <li key={id}>
                <span>{NAMES[id]}</span>
                <span>
                  {listPrice(id)} {monthlyTerms(id)}
                </span>
              </li>
            ))}
          </ul>
          <p>
            <Link href={ROUTES.pricing}>{PRICING_LINK_LABEL}</Link>
          </p>
        </div>
      </section>
    </>
  );
}
