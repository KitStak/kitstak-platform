import { describe, expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ARTICLES } from '../articles/articles-content';
import { FOOTER_COLUMNS, Footer } from '../footer';
import { LINKS } from '../site-links';
import { MEGA_MENUS, PORTAL_SIGN_IN } from '../nav/menus';
import { TEAM1 } from '../customers/team1-content';
import { HOME_ARTICLE_SLUGS } from './resources-row';
import { SolutionsGrid } from './solutions-grid';

describe('home page', () => {
  test('every article on the home page exists', () => {
    for (const slug of HOME_ARTICLE_SLUGS) {
      expect(
        ARTICLES.some((a) => a.slug === slug),
        slug,
      ).toBe(true);
    }
  });

  test('the solutions grid shows each business in the Solutions menu', () => {
    const html = renderToStaticMarkup(createElement(SolutionsGrid));
    const solutions = MEGA_MENUS.find((m) => m.id === 'solutions');
    if (!solutions || solutions.kind !== 'rail') throw new Error('no solutions menu');
    for (const item of solutions.rail.filter((i) => i.id !== 'teams')) expect(html).toContain(item.label);
  });
});

describe('footer', () => {
  const html = renderToStaticMarkup(createElement(Footer));

  test('signs in through the Portal only, never straight into one app', () => {
    expect(html).toContain(PORTAL_SIGN_IN.href);
    for (const [id, origin] of Object.entries(LINKS)) {
      if (id !== 'portal') expect(html, id).not.toContain(`href="${origin}`);
    }
  });

  test('links the legal pages', () => {
    for (const href of ['/terms', '/privacy', '/security']) expect(html).toContain(`href="${href}"`);
  });

  test('every column has links and no link repeats inside a column', () => {
    for (const col of FOOTER_COLUMNS) {
      expect(col.links.length, col.title).toBeGreaterThan(0);
      const keys = col.links.map((l) => l.href + l.label);
      expect(new Set(keys).size, col.title).toBe(keys.length);
    }
  });

  test('names the Team 1 story without its quote, so it needs no disclosure', () => {
    expect(html).toContain(TEAM1.name);
    expect(html).not.toContain(TEAM1.shortQuote);
  });
});
