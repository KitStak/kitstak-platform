import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { ARTICLES } from '../articles/articles-content';
import { TEAM1 } from '../customers/team1-content';
import { applyPrefill, DEFAULT_ANSWERS } from '../../lib/stak';
import { APP_SHOTS } from './app-shots';
import { MegaPanel } from './mega-panel';
import { FEATURED_ARTICLE, MEGA_MENUS, SIGN_IN_APPS } from './menus';
import type { MenuLink } from './menus';
import { PRODUCT_NAV } from './nav-data';

const publicDir = path.resolve(__dirname, '../../../public');
const appDir = path.resolve(__dirname, '../../app');

function allLinks(): readonly MenuLink[] {
  return MEGA_MENUS.flatMap((menu) => [
    ...menu.footer,
    ...(menu.kind === 'rail'
      ? menu.rail.flatMap((item) => [
          item,
          ...item.groups.flatMap((g) => g.links),
          { href: item.feature.href, label: item.feature.cta },
        ])
      : [...menu.groups.flatMap((g) => g.links), { href: menu.feature.href, label: menu.feature.cta }]),
  ]);
}

/** True when a site path has a page: a folder under src/app, or a dynamic article or docs page. */
function hasPage(pathname: string): boolean {
  if (pathname === '/') return true;
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] === 'articles' && parts[1]) return ARTICLES.some((a) => a.slug === parts[1]);
  if (parts[0] === 'docs' && parts.length > 1)
    return existsSync(path.resolve(__dirname, '../../../content/docs', ...parts.slice(1, 2)));
  return existsSync(path.join(appDir, ...parts));
}

describe('header menus', () => {
  test('every internal link points at a page that exists', () => {
    const missing = allLinks()
      .map((link) => link.href)
      .filter((href) => href.startsWith('/'))
      .map((href) => href.split(/[?#]/)[0] ?? '')
      .filter((pathname) => !hasPage(pathname));
    expect(missing).toEqual([]);
  });

  test('the Products menu lists every app the site sells, in order', () => {
    const products = MEGA_MENUS.find((menu) => menu.id === 'products');
    expect(products?.kind).toBe('rail');
    if (products?.kind !== 'rail') return;
    expect(products.rail.map((item) => item.id)).toEqual(['stack', ...PRODUCT_NAV.map((p) => p.id)]);
  });

  test('sign in offers the Portal and every app', () => {
    expect(SIGN_IN_APPS.map((app) => app.id)).toEqual(['portal', ...PRODUCT_NAV.map((p) => p.id)]);
  });

  test('the featured article exists with that title', () => {
    expect(ARTICLES.find((a) => a.slug === FEATURED_ARTICLE.slug)?.title).toBe(FEATURED_ARTICLE.title);
  });

  test('every card that quotes Team 1 carries the disclosure', () => {
    for (const menu of MEGA_MENUS) {
      const features = menu.kind === 'rail' ? menu.rail.map((item) => item.feature) : [menu.feature];
      for (const feature of features) {
        const text = `${feature.title} ${feature.body ?? ''}`;
        if (text.includes(TEAM1.shortQuote)) expect(feature.fineprint).toBe(TEAM1.disclosure);
      }
    }
  });

  test('every app screenshot is on disk, under 200 KB, with alt text', () => {
    for (const shot of Object.values(APP_SHOTS)) {
      if (!shot) continue;
      const file = path.join(publicDir, shot.src);
      expect(existsSync(file), shot.src).toBe(true);
      expect(statSync(file).size, shot.src).toBeLessThan(200 * 1024);
      expect(shot.alt.length).toBeGreaterThan(40);
    }
  });

  test('the Solutions links open the wizard with the business picked', () => {
    const solutions = MEGA_MENUS.find((menu) => menu.id === 'solutions');
    if (solutions?.kind !== 'rail') throw new Error('Solutions is a rail menu');
    const threePl = solutions.rail.find((item) => item.id === '3pl')!;
    const params = new URL(threePl.href, 'https://kitstak.com').searchParams;
    expect(applyPrefill(DEFAULT_ANSWERS, params).businessType).toBe('3pl');
  });

  test('each panel renders with its links', () => {
    for (const menu of MEGA_MENUS) {
      const html = renderToStaticMarkup(
        createElement(MegaPanel, {
          id: 'm',
          labelledBy: 't',
          menu,
          isOpen: true,
          pathname: '/',
          onNavigate: () => {},
        }),
      );
      expect(html).toContain('role="region"');
      for (const link of menu.footer) expect(html).toContain(link.label.replaceAll("'", '&#x27;'));
    }
  });
});
