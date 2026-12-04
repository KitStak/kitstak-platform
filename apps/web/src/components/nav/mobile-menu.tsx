'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { AppIcon } from '../app-icon';
import { StakMark } from '../stak-mark';
import { ROUTES, START_LABEL, WALKTHROUGH_LABEL, startFreeHref } from '../site-links';
import { MAIN_LINKS, MEGA_MENUS, SIGN_IN_APPS, UTILITY_LINKS } from './menus';
import type { MegaMenu, MenuLink, RailItem } from './menus';
import { isCurrentPath } from './nav-data';
import styles from './mobile-menu.module.css';

const DESKTOP_QUERY = '(min-width: 901px)';

interface MobileMenuProps {
  readonly id: string;
  readonly isOpen: boolean;
  readonly pathname: string;
  readonly onClose: () => void;
}

/**
 * Full-screen navigation for small screens: each mega menu becomes one accordion section, then the
 * plain links, the utility links and the doors into each app. Locks page scroll and takes the page
 * out of the tab order.
 */
export function MobileMenu({ id, isOpen, pathname, onClose }: MobileMenuProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<string | null>(null);

  // The section for the current page starts open.
  useEffect(() => {
    if (!isOpen) return;
    const current = MEGA_MENUS.find((menu) => menu.paths.some((path) => isCurrentPath(pathname, path)));
    setSection(current?.id ?? null);
  }, [isOpen, pathname]);

  useEffect(() => {
    if (!isOpen) return;
    const background = Array.from(document.querySelectorAll<HTMLElement>('main, footer'));
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    background.forEach((el) => el.setAttribute('inert', ''));
    panelRef.current?.querySelector<HTMLElement>('button, a')?.focus({ preventScroll: true });

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    // The drawer only exists on small screens; close it if the window grows past them.
    const wide = window.matchMedia(DESKTOP_QUERY);
    const onWiden = () => {
      if (wide.matches) onClose();
    };
    const panel = panelRef.current;
    document.addEventListener('keydown', onKey);
    wide.addEventListener('change', onWiden);
    return () => {
      document.body.style.overflow = previousOverflow;
      background.forEach((el) => el.removeAttribute('inert'));
      document.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', onWiden);
      // Hand focus back to the button that opened the drawer, unless a link took it elsewhere.
      if (panel?.contains(document.activeElement) || document.activeElement === document.body) {
        document.querySelector<HTMLElement>(`[aria-controls="${id}"]`)?.focus({ preventScroll: true });
      }
    };
  }, [isOpen, onClose, id]);

  return (
    <div id={id} ref={panelRef} className={styles.panel} data-open={isOpen || undefined} inert={!isOpen}>
      <nav aria-label="Menu" className={`container ${styles.inner}`}>
        <ul className={styles.sections} role="list">
          {MEGA_MENUS.map((menu, i) => {
            const isExpanded = section === menu.id;
            return (
              <li key={menu.id} className={styles.section} style={{ '--i': i } as React.CSSProperties}>
                <button
                  type="button"
                  className={styles.sectionButton}
                  aria-expanded={isExpanded}
                  aria-controls={`drawer-${menu.id}`}
                  onClick={() => setSection(isExpanded ? null : menu.id)}
                >
                  {menu.label}
                  <svg className={styles.sectionCaret} viewBox="0 0 10 6" width="12" height="8" aria-hidden>
                    <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                </button>
                <div
                  id={`drawer-${menu.id}`}
                  className={styles.sectionBody}
                  data-open={isExpanded || undefined}
                >
                  <div className={styles.sectionClip} inert={!isExpanded}>
                    <SectionLinks menu={menu} pathname={pathname} onClose={onClose} />
                  </div>
                </div>
              </li>
            );
          })}
          {MAIN_LINKS.map((link, i) => (
            <li
              key={link.href}
              className={styles.section}
              style={{ '--i': MEGA_MENUS.length + i } as React.CSSProperties}
            >
              <Link
                href={link.href}
                className={styles.sectionButton}
                aria-current={isCurrentPath(pathname, link.href) ? 'page' : undefined}
                onClick={onClose}
              >
                {link.label}
              </Link>
            </li>
          ))}
        </ul>

        <ul className={styles.utility} role="list">
          {UTILITY_LINKS.map((link) => (
            <li key={link.href}>
              <Link href={link.href} onClick={onClose}>
                {link.label}
              </Link>
            </li>
          ))}
          <li>
            <Link href={ROUTES.founder} onClick={onClose}>
              Talk to the founder
            </Link>
          </li>
        </ul>

        <div className={styles.actions}>
          <a href={startFreeHref()} className="btn btn-primary">
            {START_LABEL}{' '}
            <span className="btn-arrow" aria-hidden>
              →
            </span>
          </a>
          <Link href={ROUTES.demo} className="btn btn-ghost" onClick={onClose}>
            {WALKTHROUGH_LABEL}
          </Link>
        </div>

        <p className={styles.signInHeading}>Sign in to</p>
        <ul className={styles.signIn} role="list">
          {SIGN_IN_APPS.map((app) => (
            <li key={app.id}>
              <a href={app.href}>
                {app.id === 'portal' ? <StakMark lit="both" size={24} /> : <AppIcon app={app.id} size={24} />}
                <span>{app.label.replace('KitStak ', '')}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

function SectionLinks({
  menu,
  pathname,
  onClose,
}: {
  readonly menu: MegaMenu;
  readonly pathname: string;
  readonly onClose: () => void;
}) {
  if (menu.kind === 'rail') {
    return (
      <>
        <ul className={styles.items} role="list">
          {menu.rail.map((item) => (
            <li key={item.id}>
              <DrawerLink link={item} pathname={pathname} onClose={onClose}>
                <ItemIcon icon={item.icon} />
                <span>
                  <span className={styles.itemLabel}>{item.label}</span>
                  <span className={styles.itemNote}>{item.note}</span>
                </span>
              </DrawerLink>
            </li>
          ))}
        </ul>
        <FooterLinks links={menu.footer} onClose={onClose} />
      </>
    );
  }
  return (
    <>
      {menu.groups.map((group) => (
        <div key={group.heading} className={styles.group}>
          <p className={styles.groupHeading}>{group.heading}</p>
          <ul className={styles.items} role="list">
            {group.links.map((link) => (
              <li key={link.href + link.label}>
                <DrawerLink link={link} pathname={pathname} onClose={onClose}>
                  <span>
                    <span className={styles.itemLabel}>{link.label}</span>
                    {link.note ? <span className={styles.itemNote}>{link.note}</span> : null}
                  </span>
                </DrawerLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <FooterLinks links={menu.footer} onClose={onClose} />
    </>
  );
}

function FooterLinks({
  links,
  onClose,
}: {
  readonly links: readonly MenuLink[];
  readonly onClose: () => void;
}) {
  return (
    <ul className={styles.more} role="list">
      {links.map((link) => (
        <li key={link.href}>
          <Link href={link.href} onClick={onClose}>
            {link.label} <span aria-hidden>›</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function DrawerLink({
  link,
  pathname,
  onClose,
  children,
}: {
  readonly link: Pick<MenuLink, 'href' | 'external'>;
  readonly pathname: string;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}) {
  if (link.external || /^https?:\/\//.test(link.href)) {
    return (
      <a href={link.href} className={styles.item}>
        {children}
      </a>
    );
  }
  return (
    <Link
      href={link.href}
      className={styles.item}
      aria-current={isCurrentPath(pathname, link.href) ? 'page' : undefined}
      onClick={onClose}
    >
      {children}
    </Link>
  );
}

function ItemIcon({ icon }: { readonly icon: RailItem['icon'] }) {
  if (icon === 'stack') return <StakMark lit="both" size={32} />;
  if (icon === null) return <span className={styles.dot} aria-hidden />;
  return <AppIcon app={icon} size={32} />;
}
