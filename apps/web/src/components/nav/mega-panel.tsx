'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { AppIcon } from '../app-icon';
import { StakMark } from '../stak-mark';
import { START_LABEL, startFreeHref } from '../site-links';
import type { ColumnsMenu, MegaMenu, MenuFeature, MenuGroup, MenuLink, RailItem, RailMenu } from './menus';
import { isCurrentPath } from './nav-data';
import styles from './mega-panel.module.css';

/** Pointer rests this long on a rail item before the pane swaps, so a diagonal move to the pane does not. */
const RAIL_SWAP_MS = 70;

interface MegaPanelProps {
  readonly id: string;
  readonly labelledBy: string;
  readonly menu: MegaMenu;
  readonly isOpen: boolean;
  readonly pathname: string;
  readonly onNavigate: () => void;
}

/** The full-width panel under the main bar for one menu. */
export function MegaPanel({ id, labelledBy, menu, isOpen, pathname, onNavigate }: MegaPanelProps) {
  return (
    <div
      id={id}
      role="region"
      aria-labelledby={labelledBy}
      className={styles.panel}
      data-open={isOpen || undefined}
      data-kind={menu.kind}
      inert={!isOpen}
    >
      <div className={`container ${styles.body}`}>
        {menu.kind === 'rail' ? (
          <RailBody menu={menu} isOpen={isOpen} pathname={pathname} onNavigate={onNavigate} />
        ) : (
          <ColumnsBody menu={menu} pathname={pathname} onNavigate={onNavigate} />
        )}
      </div>
      <div className={styles.footer}>
        <div className={`container ${styles.footerInner}`}>
          <ul className={styles.footerLinks}>
            {menu.footer.map((link) => (
              <li key={link.href}>
                <MenuAnchor link={link} className={styles.footerLink} onNavigate={onNavigate}>
                  {link.label}{' '}
                  <span aria-hidden className={styles.chev}>
                    ›
                  </span>
                </MenuAnchor>
              </li>
            ))}
          </ul>
          <a href={startFreeHref()} className={styles.footerStart}>
            {START_LABEL}: 14 days, no card{' '}
            <span aria-hidden className={styles.chev}>
              ›
            </span>
          </a>
        </div>
      </div>
    </div>
  );
}

function RailBody({
  menu,
  isOpen,
  pathname,
  onNavigate,
}: {
  readonly menu: RailMenu;
  readonly isOpen: boolean;
  readonly pathname: string;
  readonly onNavigate: () => void;
}) {
  const first = menu.rail[0]!;
  // The pane follows the current page when it is one of the rail's own pages.
  const current = menu.rail.find((item) => isCurrentPath(pathname, item.href)) ?? first;
  const [activeId, setActiveId] = useState(current.id);
  const swapTimer = useRef<number | undefined>(undefined);

  // Each time the menu opens it starts on the current page's item, or the first.
  useEffect(() => {
    if (isOpen) setActiveId(current.id);
  }, [isOpen, current.id]);

  useEffect(() => () => window.clearTimeout(swapTimer.current), []);

  const active = menu.rail.find((item) => item.id === activeId) ?? first;

  const showSoon = (itemId: string) => (event: React.PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    window.clearTimeout(swapTimer.current);
    swapTimer.current = window.setTimeout(() => setActiveId(itemId), RAIL_SWAP_MS);
  };

  return (
    <div className={styles.rail}>
      <div className={styles.railCol}>
        <p className={styles.railHeading}>{menu.railHeading}</p>
        <ul className={styles.railList} role="list">
          {menu.rail.map((item) => (
            <li key={item.id}>
              <MenuAnchor
                link={item}
                className={styles.railItem}
                aria-current={isCurrentPath(pathname, item.href) ? 'page' : undefined}
                data-active={item.id === active.id || undefined}
                onPointerEnter={showSoon(item.id)}
                onFocus={() => setActiveId(item.id)}
                onNavigate={onNavigate}
              >
                <RailIcon icon={item.icon} />
                <span className={styles.railText}>
                  <span className={styles.railLabel}>{item.label}</span>
                  <span className={styles.railNote}>{item.note}</span>
                </span>
                <span aria-hidden className={styles.railChev}>
                  ›
                </span>
              </MenuAnchor>
            </li>
          ))}
        </ul>
      </div>

      {/* Moving onto the pane keeps it: a pending swap from crossing other rail items is dropped. */}
      <div
        className={styles.pane}
        key={active.id}
        onPointerEnter={() => window.clearTimeout(swapTimer.current)}
        aria-live="polite"
      >
        <RailPane item={active} pathname={pathname} onNavigate={onNavigate} />
      </div>
    </div>
  );
}

function RailPane({
  item,
  pathname,
  onNavigate,
}: {
  readonly item: RailItem;
  readonly pathname: string;
  readonly onNavigate: () => void;
}) {
  return (
    <>
      <div className={styles.paneMain}>
        <div className={styles.overview}>
          <p className={styles.overviewTitle}>{item.overview.title}</p>
          <p className={styles.overviewBody}>{item.overview.body}</p>
          <MenuAnchor link={item} className={styles.overviewCta} onNavigate={onNavigate}>
            {item.overview.cta}{' '}
            <span aria-hidden className="btn-arrow">
              →
            </span>
          </MenuAnchor>
        </div>
        <div className={styles.groups} data-count={item.groups.length}>
          {item.groups.map((group) => (
            <Group key={group.heading} group={group} pathname={pathname} onNavigate={onNavigate} />
          ))}
        </div>
      </div>
      <Feature feature={item.feature} onNavigate={onNavigate} />
    </>
  );
}

function ColumnsBody({
  menu,
  pathname,
  onNavigate,
}: {
  readonly menu: ColumnsMenu;
  readonly pathname: string;
  readonly onNavigate: () => void;
}) {
  return (
    <div className={styles.columns} style={{ '--cols': menu.groups.length } as React.CSSProperties}>
      <div className={styles.columnGroups}>
        {menu.groups.map((group) => (
          <Group key={group.heading} group={group} pathname={pathname} onNavigate={onNavigate} />
        ))}
      </div>
      <Feature feature={menu.feature} onNavigate={onNavigate} />
    </div>
  );
}

function Group({
  group,
  pathname,
  onNavigate,
}: {
  readonly group: MenuGroup;
  readonly pathname: string;
  readonly onNavigate: () => void;
}) {
  return (
    <section className={styles.group} aria-label={group.heading}>
      <p className={styles.groupHeading}>{group.heading}</p>
      <ul className={styles.groupList} role="list">
        {group.links.map((link) => (
          <li key={link.href + link.label}>
            <MenuAnchor
              link={link}
              className={styles.groupLink}
              aria-current={isCurrentPath(pathname, link.href) ? 'page' : undefined}
              onNavigate={onNavigate}
            >
              <span className={styles.groupLabel}>{link.label}</span>
              {link.note ? <span className={styles.groupNote}>{link.note}</span> : null}
            </MenuAnchor>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Feature({
  feature,
  onNavigate,
}: {
  readonly feature: MenuFeature;
  readonly onNavigate: () => void;
}) {
  const link = { href: feature.href, label: feature.cta, external: feature.external };
  return (
    <aside className={styles.feature} data-has-image={feature.image ? true : undefined}>
      {feature.image ? (
        <MenuAnchor
          link={link}
          className={styles.featureShot}
          tabIndex={-1}
          aria-hidden
          onNavigate={onNavigate}
        >
          <img
            src={feature.image.src}
            alt=""
            width={feature.image.width}
            height={feature.image.height}
            loading="lazy"
            decoding="async"
          />
        </MenuAnchor>
      ) : null}
      <p className={styles.featureEyebrow}>{feature.eyebrow}</p>
      <p className={styles.featureTitle}>{feature.title}</p>
      {feature.body ? <p className={styles.featureBody}>{feature.body}</p> : null}
      <MenuAnchor link={link} className={styles.featureCta} onNavigate={onNavigate}>
        {feature.cta}{' '}
        <span aria-hidden className="btn-arrow">
          →
        </span>
      </MenuAnchor>
      {feature.fineprint ? <p className={styles.fineprint}>{feature.fineprint}</p> : null}
    </aside>
  );
}

function RailIcon({ icon }: { readonly icon: RailItem['icon'] }) {
  if (icon === 'stack') return <StakMark lit="both" size={32} />;
  if (icon === null) return <span className={styles.railDot} aria-hidden />;
  return <AppIcon app={icon} size={32} />;
}

type AnchorProps = Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  readonly link: Pick<MenuLink, 'href' | 'external'>;
  readonly onNavigate: () => void;
  readonly 'data-active'?: boolean;
};

/** A Next link for pages on this site; a plain anchor for sign-up and the apps. */
function MenuAnchor({ link, onNavigate, children, ...rest }: AnchorProps) {
  const isExternal = link.external || /^https?:\/\//.test(link.href);
  if (isExternal) {
    return (
      <a href={link.href} {...rest}>
        {children}
      </a>
    );
  }
  return (
    <Link href={link.href} onClick={onNavigate} {...rest}>
      {children}
    </Link>
  );
}
