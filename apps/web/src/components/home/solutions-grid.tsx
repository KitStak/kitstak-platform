import Link from 'next/link';
import { AppIcon } from '../app-icon';
import { MEGA_MENUS } from '../nav/menus';
import type { RailItem } from '../nav/menus';
import styles from './home.module.css';

/** The business types from the Solutions menu, as tiles. The same words and links as the menu. */
const SOLUTIONS: readonly RailItem[] = (() => {
  const menu = MEGA_MENUS.find((m) => m.id === 'solutions');
  return menu?.kind === 'rail' ? menu.rail.filter((item) => item.id !== 'teams') : [];
})();

export function SolutionsGrid() {
  return (
    <section id="solutions" className="section" aria-labelledby="solutions-heading">
      <div className="container">
        <div className={styles.head}>
          <div>
            <p className={styles.eyebrow} data-reveal>
              Solutions
            </p>
            <h2 id="solutions-heading" className="h2" data-reveal>
              Find the apps for your kind of business.
            </h2>
          </div>
          <p className="lead" data-reveal style={{ '--reveal-delay': 120 } as React.CSSProperties}>
            Pick your kind of business and we suggest the apps to start with. Change the mix any time.
          </p>
        </div>

        <ul className={styles.tiles} role="list">
          {SOLUTIONS.map((item, i) => {
            const stack = item.groups[0]?.links ?? [];
            return (
              <li key={item.id} data-reveal style={{ '--reveal-delay': i * 80 } as React.CSSProperties}>
                <Link href={item.href} className={styles.tile}>
                  <span className={styles.tileTop}>
                    {item.icon && item.icon !== 'stack' ? <AppIcon app={item.icon} size={40} /> : null}
                    <span className={styles.tileLabel}>{item.label}</span>
                  </span>
                  <span className={styles.tileTitle}>{item.overview.title}</span>
                  <span className={styles.tileBody}>{item.overview.body}</span>
                  <span className={styles.chips}>
                    {stack.map((link) => (
                      <span key={link.label} className={styles.chip}>
                        {link.label.replace('KitStak ', '')}
                      </span>
                    ))}
                  </span>
                  <span className={styles.tileCta}>
                    {item.overview.cta}{' '}
                    <span className="btn-arrow" aria-hidden>
                      →
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
