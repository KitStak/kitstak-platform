'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Logo } from './logo';
import { MegaPanel } from './nav/mega-panel';
import { MAIN_LINKS, MEGA_MENUS, PORTAL_SIGN_IN, UTILITY_LINKS, UTILITY_NEWS } from './nav/menus';
import { MobileMenu } from './nav/mobile-menu';
import { isCurrentPath } from './nav/nav-data';
import { ROUTES, START_LABEL, WALKTHROUGH_LABEL, startFreeHref } from './site-links';
import styles from './header.module.css';

/** Pointer rests this long on a trigger before its menu opens, so passing over the bar opens nothing. */
const HOVER_OPEN_MS = 90;
/** Pointer can leave the menu this long and come back without it closing. */
const HOVER_CLOSE_MS = 220;
const TINT_AFTER_PX = 8;

/** `solid`: always the light bar, for pages that open on a light background (the docs). */
export function Header({ solid = false }: { readonly solid?: boolean } = {}) {
  const pathname = usePathname();
  const [isScrolled, setIsScrolled] = useState(false);
  const [isTinted, setIsTinted] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const zoneRef = useRef<HTMLDivElement>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  /** True once a menu was opened or kept open on purpose (click, keyboard): leaving it does not close it. */
  const isPinned = useRef(false);

  const clearTimers = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  };

  const openIdRef = useRef<string | null>(null);
  openIdRef.current = openId;

  const closeMenu = useCallback((focusTrigger = false) => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    isPinned.current = false;
    const current = openIdRef.current;
    setOpenId(null);
    if (focusTrigger && current) document.getElementById(`menu-trigger-${current}`)?.focus();
  }, []);

  // Transparent over the navy hero (#top), solid once the hero has scrolled away.
  useEffect(() => {
    const hero = document.getElementById('top');
    const onScroll = () => {
      const headerHeight = headerRef.current?.offsetHeight ?? 0;
      const limit = hero ? hero.offsetHeight - headerHeight : 0;
      setIsScrolled(window.scrollY > Math.max(limit, 0));
      setIsTinted(window.scrollY > TINT_AFTER_PX);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [pathname]);

  // Any navigation closes whatever is open.
  useEffect(() => {
    closeMenu();
    setIsDrawerOpen(false);
  }, [pathname, closeMenu]);

  // A menu open on purpose closes with Escape or a press anywhere outside the menus.
  useEffect(() => {
    if (!openId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu(true);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!zoneRef.current?.contains(event.target as Node)) closeMenu();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [openId, closeMenu]);

  useEffect(() => () => clearTimers(), []);

  const onTriggerEnter = (id: string) => (event: React.PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    clearTimers();
    if (openId === id) return;
    // Moving along the bar from one open menu to the next swaps at once; the first one waits a beat.
    if (openId) {
      isPinned.current = false;
      setOpenId(id);
      return;
    }
    openTimer.current = window.setTimeout(() => {
      isPinned.current = false;
      setOpenId(id);
    }, HOVER_OPEN_MS);
  };

  const onTriggerClick = (id: string) => {
    clearTimers();
    if (openId === id) {
      // A click right after hover-open pins the menu instead of closing what the pointer just opened.
      if (!isPinned.current) {
        isPinned.current = true;
        return;
      }
      closeMenu();
      return;
    }
    isPinned.current = true;
    setOpenId(id);
  };

  const onTriggerKey = (id: string) => (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    isPinned.current = true;
    setOpenId(id);
    // Focus the first link once the panel is visible.
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`#menu-${id} a, #menu-${id} button`)?.focus();
    });
  };

  const onZoneEnter = (event: React.PointerEvent) => {
    if (event.pointerType === 'mouse') window.clearTimeout(closeTimer.current);
  };
  const onZoneLeave = (event: React.PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    window.clearTimeout(openTimer.current);
    if (isPinned.current) return;
    closeTimer.current = window.setTimeout(() => setOpenId(null), HOVER_CLOSE_MS);
  };
  const onZoneBlur = (event: React.FocusEvent) => {
    // Switching windows blurs too; only close when focus moved somewhere else on the page.
    if (!document.hasFocus()) return;
    if (event.relatedTarget === null && zoneRef.current?.matches(':hover')) return;
    if (!zoneRef.current?.contains(event.relatedTarget as Node | null)) closeMenu();
  };

  const closeAll = useCallback(() => {
    closeMenu();
    setIsDrawerOpen(false);
  }, [closeMenu]);

  const isMenuOpen = openId !== null;
  const isSolid = solid || isScrolled || isMenuOpen || isDrawerOpen;

  return (
    <header
      id="site-header"
      ref={headerRef}
      className={styles.header}
      data-solid={isSolid || undefined}
      data-tinted={(isTinted && !isSolid) || undefined}
      data-menu-open={isMenuOpen || undefined}
    >
      <a href="#main" className={styles.skip}>
        Skip to content
      </a>

      <div className={styles.utility}>
        <div className={`container ${styles.utilityInner}`}>
          <Link href={UTILITY_NEWS.href} className={styles.news}>
            <span className={styles.newsTag}>New</span>
            <span className={styles.newsText}>{UTILITY_NEWS.label}</span>
            <span aria-hidden className={styles.newsArrow}>
              →
            </span>
          </Link>
          <nav aria-label="Utility" className={styles.utilityNav}>
            {UTILITY_LINKS.map((link) => (
              <Link key={link.href} href={link.href} className={styles.utilityLink}>
                {link.label}
              </Link>
            ))}
            <a href={PORTAL_SIGN_IN.href} className={`${styles.utilityLink} ${styles.signIn}`}>
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
                <circle cx="8" cy="5.5" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path
                  d="M2.5 14c.8-2.6 3-4 5.5-4s4.7 1.4 5.5 4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
              </svg>
              {PORTAL_SIGN_IN.label}
            </a>
          </nav>
        </div>
      </div>

      <div className={styles.bar}>
        <div className={`container ${styles.inner}`}>
          <Link href={ROUTES.home} className={styles.brand} aria-label="KitStak home" onClick={closeAll}>
            <Logo height={20} tone={isSolid ? 'auto' : 'inverse'} />
          </Link>

          <div
            ref={zoneRef}
            className={styles.zone}
            onPointerEnter={onZoneEnter}
            onPointerLeave={onZoneLeave}
            onBlur={onZoneBlur}
          >
            <nav aria-label="Main navigation" className={styles.nav}>
              <ul className={styles.navList}>
                {MEGA_MENUS.map((menu) => {
                  const isOpen = openId === menu.id;
                  const isCurrent = menu.paths.some((path) => isCurrentPath(pathname, path));
                  return (
                    <li key={menu.id}>
                      <button
                        id={`menu-trigger-${menu.id}`}
                        type="button"
                        className={styles.link}
                        aria-expanded={isOpen}
                        aria-controls={`menu-${menu.id}`}
                        data-current={isCurrent || undefined}
                        onPointerEnter={onTriggerEnter(menu.id)}
                        onClick={() => onTriggerClick(menu.id)}
                        onKeyDown={onTriggerKey(menu.id)}
                      >
                        {menu.label}
                        <svg className={styles.caret} viewBox="0 0 10 6" width="10" height="6" aria-hidden>
                          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
                        </svg>
                      </button>
                    </li>
                  );
                })}
                {MAIN_LINKS.map((item) => (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className={styles.link}
                      aria-current={isCurrentPath(pathname, item.href) ? 'page' : undefined}
                      onPointerEnter={(event) => {
                        // Pointing at a plain link along the bar closes a menu opened by hover.
                        if (event.pointerType === 'mouse' && !isPinned.current) closeMenu();
                      }}
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>

            <div className={styles.panels}>
              {MEGA_MENUS.map((menu) => (
                <MegaPanel
                  key={menu.id}
                  id={`menu-${menu.id}`}
                  labelledBy={`menu-trigger-${menu.id}`}
                  menu={menu}
                  isOpen={openId === menu.id}
                  pathname={pathname}
                  onNavigate={closeAll}
                />
              ))}
            </div>
          </div>

          <div className={styles.actions}>
            <Link href={ROUTES.demo} className={styles.walkthrough}>
              {WALKTHROUGH_LABEL}
            </Link>
            {/* The short road: four fields on portal sign-up. The wizard is "Help me choose" in the menus. */}
            <a href={startFreeHref()} className={`btn btn-primary ${styles.cta}`} data-testid="header-start">
              {START_LABEL}
            </a>
            <button
              type="button"
              className={styles.burger}
              aria-expanded={isDrawerOpen}
              aria-controls="mobile-menu"
              aria-label="Menu"
              onClick={() => setIsDrawerOpen((open) => !open)}
            >
              <span aria-hidden />
              <span aria-hidden />
            </button>
          </div>
        </div>
      </div>

      <div className={styles.scrim} aria-hidden onClick={() => closeMenu()} />
      <MobileMenu id="mobile-menu" isOpen={isDrawerOpen} pathname={pathname} onClose={closeAll} />
    </header>
  );
}
