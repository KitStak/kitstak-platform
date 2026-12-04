'use client';

import { useEffect, useRef, useState } from 'react';
import { AppIcon } from '../app-icon';
import { StakMark } from '../stak-mark';
import { SIGN_IN_APPS } from './menus';
import styles from './sign-in-menu.module.css';

const HOVER_CLOSE_MS = 200;

/** "Sign in" in the utility bar: the Portal, then a door straight into each app. */
export function SignInMenu() {
  const [isOpen, setIsOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setIsOpen(false);
      buttonRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [isOpen]);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  return (
    <div
      ref={wrapRef}
      className={styles.wrap}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') return;
        window.clearTimeout(closeTimer.current);
        setIsOpen(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'mouse') return;
        closeTimer.current = window.setTimeout(() => setIsOpen(false), HOVER_CLOSE_MS);
      }}
      onBlur={(event) => {
        if (!document.hasFocus()) return;
        if (!wrapRef.current?.contains(event.relatedTarget as Node | null)) setIsOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={styles.trigger}
        aria-expanded={isOpen}
        aria-controls="sign-in-menu"
        onClick={() => setIsOpen((open) => !open)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown') return;
          event.preventDefault();
          setIsOpen(true);
          window.requestAnimationFrame(() =>
            wrapRef.current?.querySelector<HTMLElement>('#sign-in-menu a')?.focus(),
          );
        }}
      >
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
          <circle cx="8" cy="5.5" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M2.5 14c.8-2.6 3-4 5.5-4s4.7 1.4 5.5 4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
        </svg>
        Sign in
        <svg className={styles.caret} viewBox="0 0 10 6" width="9" height="6" aria-hidden>
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </button>
      <div id="sign-in-menu" className={styles.panel} data-open={isOpen || undefined} inert={!isOpen}>
        <p className={styles.heading}>Sign in to</p>
        <ul className={styles.list} role="list">
          {SIGN_IN_APPS.map((app) => (
            <li key={app.id}>
              <a href={app.href} className={styles.item} data-primary={app.id === 'portal' || undefined}>
                {app.id === 'portal' ? <StakMark lit="both" size={26} /> : <AppIcon app={app.id} size={26} />}
                <span>{app.label}</span>
              </a>
            </li>
          ))}
        </ul>
        <p className={styles.note}>One sign-in opens every app your team uses.</p>
      </div>
    </div>
  );
}
