import Link from 'next/link';
import { ROUTES } from '../site-links';
import { AppIcon } from '../app-icon';
import type { AppId } from '../app-icon';
import styles from './product-hero.module.css';

export interface HeroAction {
  readonly href: string;
  readonly label: string;
}

export interface HeroFact {
  readonly value: string;
  readonly label: string;
}

interface ProductHeroProps {
  /** Product tag shown beside the mark, e.g. "KitStak WMS". */
  readonly product: string;
  readonly app: AppId;
  /** One sentence-case heading. Preferred on marketing pages. */
  readonly title?: string;
  /** Kept for Crew and Ledger, which still pass a line list. Rendered without a red last line. */
  readonly lines?: readonly string[];
  readonly lead: string;
  readonly primary: HeroAction;
  readonly secondary: HeroAction;
  readonly visual: React.ReactNode;
  /** Accepted so existing pages compile. The stat strip is not rendered. */
  readonly facts?: readonly HeroFact[];
  /** Status beside the product name, such as "Coming soon" on Crew and Ledger. */
  readonly badge?: string;
  /**
   * `stacked` puts the visual under the copy at the full width of the page. For a wide picture, such
   * as a product screenshot, that would be too small to read in half the width.
   */
  readonly layout?: 'split' | 'stacked';
  /** How many facts a phone shows, when the full strip would take too much of a small screen. */
  readonly phoneFacts?: 2;
}

/** The size of the app icon beside the product name. Every app mark fills its square about the same. */
const CRUMB_ICON_SIZE = 30;

export function ProductHero({
  product,
  app,
  title,
  lines,
  lead,
  primary,
  secondary,
  visual,
  facts,
  badge,
  layout = 'split',
}: ProductHeroProps) {
  const heading = title ?? lines?.join(' ') ?? product;
  return (
    <section id="top" className={styles.hero} aria-labelledby="hero-heading">
      <div className={`container ${styles.inner}`} data-layout={layout}>
        <div className={styles.copy}>
          <nav aria-label="Breadcrumb" className={styles.crumbs}>
            <Link href={ROUTES.products}>Products</Link>
            <span aria-hidden>/</span>
            <span className={styles.crumbHere} aria-current="page">
              <AppIcon app={app} size={CRUMB_ICON_SIZE} />
              {product}
            </span>
            {badge ? <span className={styles.badge}>{badge}</span> : null}
          </nav>
          <h1 id="hero-heading" className={styles.title}>
            {heading}
          </h1>
          <div className={styles.pitch}>
            <p className={styles.lead}>{lead}</p>
            <div className={styles.actions}>
              <Link href={primary.href} className="btn btn-primary">
                {primary.label}
              </Link>
              <Link href={secondary.href} className="btn btn-ghost">
                {secondary.label}
              </Link>
            </div>
          </div>
          {facts && facts.length > 0 ? (
            <dl className={styles.facts}>
              {facts.map((fact) => (
                <div key={fact.label}>
                  <dt className={styles.factValue}>{fact.value}</dt>
                  <dd className={styles.factLabel}>{fact.label}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
        <div className={styles.visual}>{visual}</div>
      </div>
    </section>
  );
}
