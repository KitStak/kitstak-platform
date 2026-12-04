'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { AppIcon } from '../app-icon';
import type { AppId } from '../app-icon';
import { MEGA_MENUS } from '../nav/menus';
import type { RailItem } from '../nav/menus';
import styles from './app-tour.module.css';

/** The apps, as the Products menu lists them: the same overview, links and real screen. */
const APPS: readonly (RailItem & { readonly icon: AppId })[] = (() => {
  const products = MEGA_MENUS.find((menu) => menu.id === 'products');
  if (!products || products.kind !== 'rail') return [];
  return products.rail.filter(
    (item): item is RailItem & { readonly icon: AppId } =>
      item.id !== 'stack' && item.icon !== null && item.icon !== 'stack',
  );
})();

/**
 * The app tour on the home page: one tab per app, each with what it runs, what it does and a real
 * screen of it with sample data. Tabs follow the WAI-ARIA pattern (arrows, Home and End move).
 */
export function AppTour() {
  const [active, setActive] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const app = APPS[active];
  if (!app) return null;

  const onKeyDown = (event: React.KeyboardEvent) => {
    const last = APPS.length - 1;
    const next =
      event.key === 'ArrowRight'
        ? (active + 1) % APPS.length
        : event.key === 'ArrowLeft'
          ? (active - 1 + APPS.length) % APPS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
    tabRefs.current[next]?.focus();
  };

  const image = app.feature.image;

  return (
    <section id="apps" className={`section ${styles.section}`} aria-labelledby="apps-heading">
      <div className="container">
        <div className={styles.intro}>
          <p className={styles.eyebrow} data-reveal>
            The apps
          </p>
          <h2 id="apps-heading" className="h2" data-reveal>
            Six apps. One stack. See them working.
          </h2>
          <p className="lead" data-reveal style={{ '--reveal-delay': 120 } as React.CSSProperties}>
            Start with the one you need and add the rest when you are ready. Every screen below is the real
            app with sample data.
          </p>
        </div>

        <div
          className={styles.tabs}
          role="tablist"
          aria-label="KitStak apps"
          onKeyDown={onKeyDown}
          data-reveal
        >
          {APPS.map((item, i) => (
            <button
              key={item.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              id={`app-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={i === active}
              aria-controls="app-panel"
              tabIndex={i === active ? 0 : -1}
              className={styles.tab}
              onClick={() => setActive(i)}
            >
              <AppIcon app={item.icon} size={28} />
              <span>{item.label.replace('KitStak ', '')}</span>
            </button>
          ))}
        </div>

        <div
          id="app-panel"
          role="tabpanel"
          aria-labelledby={`app-tab-${app.id}`}
          className={styles.panel}
          key={app.id}
          tabIndex={0}
        >
          <div className={styles.copy}>
            <div className={styles.name}>
              <AppIcon app={app.icon} size={40} />
              <span>{app.label}</span>
            </div>
            <h3 className={styles.title}>{app.overview.title}</h3>
            <p className={styles.body}>{app.overview.body}</p>
            <ul className={styles.points} role="list">
              {app.groups
                .flatMap((group) => group.links)
                .map((link) => (
                  <li key={link.href}>
                    <Link href={link.href}>
                      <span className={styles.pointLabel}>{link.label}</span>
                      {link.note ? <span className={styles.pointNote}>{link.note}</span> : null}
                    </Link>
                  </li>
                ))}
            </ul>
            <div className={styles.actions}>
              <Link href={app.href} className="btn btn-primary">
                {app.overview.cta}{' '}
                <span className="btn-arrow" aria-hidden>
                  →
                </span>
              </Link>
              <Link href={app.feature.href} className={`text-link ${styles.start}`}>
                {app.feature.cta}
              </Link>
            </div>
          </div>

          {image ? (
            <figure className={styles.shot}>
              <div className={styles.chrome} aria-hidden>
                <span />
                <span />
                <span />
                <span className={styles.url}>{app.id}.kitstak.app</span>
              </div>
              <img
                src={image.src}
                alt={image.alt}
                width={image.width}
                height={image.height}
                decoding="async"
              />
              <figcaption>
                <strong>{image.caption}.</strong> A real {app.label} screen with sample data.
              </figcaption>
            </figure>
          ) : null}
        </div>
      </div>
    </section>
  );
}
