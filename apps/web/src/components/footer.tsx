import Link from 'next/link';
import { Logo } from './logo';
import { PLANNED_NAV, PRODUCT_NAV } from './nav/nav-data';
import { ROUTES } from './site-links';
import styles from './footer.module.css';

interface FooterLink {
  readonly href: string;
  readonly label: string;
}

const COLUMNS: readonly { readonly title: string; readonly links: readonly FooterLink[] }[] = [
  {
    title: 'Product',
    links: [
      ...PRODUCT_NAV.map((product) => ({ href: product.href, label: product.name })),
      ...PLANNED_NAV.map((product) => ({ href: product.href, label: `${product.name} (${product.status ?? 'Coming soon'})` })),
      { href: ROUTES.products, label: 'All products' },
      { href: ROUTES.pricing, label: 'Pricing' },
    ],
  },
  {
    title: 'Resources',
    links: [
      { href: ROUTES.docs, label: 'Docs' },
      { href: ROUTES.articles, label: 'Articles' },
      { href: ROUTES.customers, label: 'Customer stories' },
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
            <Logo height={22} />
          </Link>
          <p className={styles.tag}>Customers, projects, inventory, job profit, people and finances in one system.</p>
        </div>
        <nav aria-label="Footer" className={styles.cols}>
          {COLUMNS.map((col) => (
            <div key={col.title} className={styles.col}>
              <h3 className={styles.colTitle}>{col.title}</h3>
              <ul>
                {col.links.map((link) => (
                  <li key={link.label}>
                    <Link href={link.href}>{link.label}</Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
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
