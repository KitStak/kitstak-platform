import Link from 'next/link';
import { Logo } from './logo';
import { PLANNED_NAV, PRODUCT_NAV } from './nav/nav-data';
import { CONTACT, ROUTES } from './site-links';
import styles from './footer.module.css';

interface FooterLink {
  readonly href: string;
  readonly label: string;
}

const GROUPS: readonly { readonly title: string; readonly links: readonly FooterLink[] }[] = [
  {
    title: 'Products',
    links: [
      ...PRODUCT_NAV.map((product) => ({ href: product.href, label: product.name })),
      ...PLANNED_NAV.map((product) => ({
        href: product.href,
        label: `${product.name} (${product.status ?? 'Coming soon'})`,
      })),
    ],
  },
  {
    title: 'Plans',
    links: [
      { href: ROUTES.products, label: 'All products' },
      { href: ROUTES.pricing, label: 'Pricing' },
    ],
  },
  {
    title: 'Resources',
    links: [
      { href: ROUTES.docs, label: 'Docs' },
      { href: ROUTES.articles, label: 'Articles' },
    ],
  },
  {
    title: 'Customers',
    links: [
      { href: ROUTES.customers, label: 'Customer stories' },
      { href: ROUTES.team1, label: 'Team 1' },
    ],
  },
  {
    title: 'Company',
    links: [
      { href: ROUTES.contact, label: 'Contact' },
      { href: ROUTES.security, label: 'Security' },
    ],
  },
];

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={`container ${styles.inner}`}>
        <div className={styles.brand}>
          <Link href={ROUTES.home} aria-label="KitStak home">
            <Logo height={22} tone="inverse" />
          </Link>
          <p className={styles.tag}>Customers, projects, inventory, job profit, people and finances in one system.</p>
        </div>
        <div className={styles.columns}>
          <nav aria-label="Footer" className={styles.cols}>
            {GROUPS.map((group) => (
              <div key={group.title} className={styles.col}>
                <h3 className={styles.colTitle}>{group.title}</h3>
                <ul>
                  {group.links.map((link) => (
                    <li key={link.label}>
                      <Link href={link.href}>{link.label}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <div className={styles.contact}>
            <h3 className={styles.colTitle}>Contact</h3>
            <p>
              <a href={`mailto:${CONTACT.email}`}>{CONTACT.email}</a>
            </p>
            <p>
              <Link href={ROUTES.demo}>Book a demo</Link>
            </p>
          </div>
        </div>
      </div>
      <div className={`container ${styles.base}`}>
        <span>© {new Date().getFullYear()} KitStak</span>
        <span className={styles.legal}>
          <Link href={ROUTES.terms}>Terms</Link>
          <Link href={ROUTES.privacy}>Privacy</Link>
        </span>
      </div>
    </footer>
  );
}
