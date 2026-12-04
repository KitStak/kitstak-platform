import Link from 'next/link';
import { AppIcon } from '../app-icon';
import { PLANNED_NAV, PRODUCT_NAV, isCurrentPath } from './nav-data';
import { ROUTES } from '../site-links';
import styles from './products-menu.module.css';

interface ProductsMenuProps {
  readonly id: string;
  readonly isOpen: boolean;
  readonly pathname: string;
  readonly onNavigate: () => void;
}

const PRODUCTS = [...PRODUCT_NAV, ...PLANNED_NAV];

/** Compact dropdown under Products: six apps, then All products and Pricing. */
export function ProductsMenu({ id, isOpen, pathname, onNavigate }: ProductsMenuProps) {
  return (
    <div id={id} className={styles.panel} data-open={isOpen || undefined} inert={!isOpen} aria-label="Products">
      <ul className={styles.list}>
        {PRODUCTS.map((product) => (
          <li key={product.id}>
            <Link
              href={product.href}
              className={styles.item}
              aria-current={isCurrentPath(pathname, product.href) ? 'page' : undefined}
              onClick={onNavigate}
            >
              <AppIcon app={product.id} size={24} />
              <span>
                <span className={styles.name}>
                  {product.tag}
                  {product.status ? <span className={styles.status}>{product.status}</span> : null}
                </span>
                <span className={styles.blurb}>{product.blurb}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <div className={styles.foot}>
        <Link href={ROUTES.products} onClick={onNavigate}>
          All products
        </Link>
        <Link href={ROUTES.pricing} onClick={onNavigate}>
          Pricing
        </Link>
      </div>
    </div>
  );
}
