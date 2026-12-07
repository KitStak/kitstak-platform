import Link from 'next/link';
import { Logo } from './logo';
import { MEGA_MENUS, PORTAL_SIGN_IN } from './nav/menus';
import type { MegaMenu, MenuLink } from './nav/menus';
import { ROUTES, START_LABEL, WALKTHROUGH_LABEL, startFreeHref } from './site-links';
import { TRIAL_DAYS, WMS_TRIAL_DAYS } from '@/lib/pricing';
import styles from './footer.module.css';

interface FooterColumn {
  readonly title: string;
  readonly links: readonly MenuLink[];
}

function menu(id: string): MegaMenu | undefined {
  return MEGA_MENUS.find((m) => m.id === id);
}

/** A rail menu's items as plain links, leaving out the ones named in `skip`. */
function railLinks(id: string, skip: readonly string[] = []): readonly MenuLink[] {
  const m = menu(id);
  if (!m || m.kind !== 'rail') return [];
  return m.rail
    .filter((item) => !skip.includes(item.id))
    .map(({ href, label, external }) => ({ href, label, external }));
}

/** A columns menu's links, all groups in order. */
function groupLinks(id: string): readonly MenuLink[] {
  const m = menu(id);
  if (!m || m.kind !== 'columns') return [];
  return m.groups.flatMap((group) =>
    group.links.map(({ href, label, external }) => ({ href, label, external })),
  );
}

/** The footer columns, built from the same menus as the header so the two never disagree. */
export const FOOTER_COLUMNS: readonly FooterColumn[] = [
  {
    title: 'Products',
    links: [
      ...railLinks('products', ['stack']),
      { href: ROUTES.products, label: 'Compare products' },
      { href: ROUTES.bundle, label: 'Bundle and save' },
      { href: ROUTES.pricing, label: 'Pricing' },
    ],
  },
  { title: 'Solutions', links: railLinks('solutions', ['teams']) },
  { title: 'Resources', links: groupLinks('resources') },
  {
    title: 'Company',
    links: [
      { href: ROUTES.platform, label: 'Platform' },
      { href: ROUTES.customers, label: 'Customers' },
      ...groupLinks('customers').filter((link) => link.href !== ROUTES.customers),
      { href: ROUTES.demo, label: WALKTHROUGH_LABEL },
      PORTAL_SIGN_IN,
    ],
  },
];

const LEGAL: readonly MenuLink[] = [
  { href: ROUTES.terms, label: 'Terms' },
  { href: ROUTES.privacy, label: 'Privacy' },
  { href: ROUTES.security, label: 'Security' },
  { href: ROUTES.contact, label: 'Contact' },
];

function FooterLink({ link, className }: { readonly link: MenuLink; readonly className?: string }) {
  if (link.external || /^https?:\/\//.test(link.href)) {
    return (
      <a href={link.href} className={className}>
        {link.label}
      </a>
    );
  }
  return (
    <Link href={link.href} className={className}>
      {link.label}
    </Link>
  );
}

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.band}>
        <div className={`container ${styles.bandInner}`}>
          <div>
            <p className={styles.bandTitle}>
              Try any app free for {TRIAL_DAYS} days, {WMS_TRIAL_DAYS} with the WMS.
            </p>
            <p className={styles.bandBody}>
              No card needed. Start with one app and add more when you need them.
            </p>
          </div>
          <div className={styles.bandActions}>
            <a href={startFreeHref()} className="btn btn-primary">
              {START_LABEL}{' '}
              <span className="btn-arrow" aria-hidden>
                →
              </span>
            </a>
            <Link href={ROUTES.demo} className={`btn ${styles.ghost}`}>
              {WALKTHROUGH_LABEL}
            </Link>
          </div>
        </div>
      </div>

      <div className={`container ${styles.inner}`}>
        <div className={styles.brand}>
          <Link href={ROUTES.home} aria-label="KitStak home" className={styles.logo}>
            <Logo height={22} tone="inverse" />
          </Link>
          <p className={styles.tag}>CRM, WMS, Projects, Pulse, Crew and Ledger on one stack.</p>
          <p className={styles.motto}>Sell it. Stock it. Ship it.</p>
        </div>
        <nav aria-label="Footer" className={styles.cols}>
          {FOOTER_COLUMNS.map((col) => (
            <div key={col.title} className={styles.col}>
              <h2 className={styles.colTitle}>{col.title}</h2>
              <ul role="list">
                {col.links.map((link) => (
                  <li key={link.href + link.label}>
                    <FooterLink link={link} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>

      <div className={styles.base}>
        <div className={`container ${styles.baseInner}`}>
          <span>© {new Date().getFullYear()} KitStak</span>
          <ul className={styles.legal} role="list">
            {LEGAL.map((link) => (
              <li key={link.href}>
                <FooterLink link={link} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </footer>
  );
}
