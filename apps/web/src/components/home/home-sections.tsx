import Link from 'next/link';
import { listPrice, monthlyTerms } from '@/lib/pricing';
import { TEAM1 } from '../customers/team1-content';
import { PRODUCT_IDS, PRODUCT_ROUTE, ROUTES, PRICING_LINK_LABEL } from '../site-links';
import type { ProductId } from '../site-links';
import styles from './home-sections.module.css';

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

/** The home page under the hero: the problem, four products, the customer, and prices. */
export function HomeSections() {
  return (
    <>
      <section className="section" aria-labelledby="problem-heading">
        <div className={`container ${styles.problem}`}>
          <h2 id="problem-heading">Customers, inventory and the books in one system</h2>
          <p>
            A growing business often keeps customers in one tool, inventory in another, and profit in a spreadsheet.
          </p>
          <p>KitStak keeps the customer, the work and the bill together, so the same work is not typed in twice.</p>
        </div>
      </section>

      <section className={`section ${styles.sunken}`} aria-label="Products">
        <div className="container">
          <ul className={styles.cards}>
            {PRODUCTS.map((product) => (
              <li key={product.id} className={styles.card}>
                <h2>{product.title}</h2>
                <p>{product.body}</p>
                <Link href={PRODUCT_ROUTE[product.id]}>{NAMES[product.id]}</Link>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="section" aria-labelledby="team1-heading">
        <div className={`container ${styles.story}`}>
          <h2 id="team1-heading">How Team 1 runs on KitStak</h2>
          <blockquote>
            <p>“{TEAM1.shortQuote}”</p>
          </blockquote>
          <p className={styles.cite}>
            {TEAM1.person.name}, {TEAM1.person.title}
          </p>
          <p>{TEAM1.disclosure}</p>
          <p>
            <Link href={ROUTES.team1}>Team 1: fulfillment and supplier services</Link>
          </p>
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
