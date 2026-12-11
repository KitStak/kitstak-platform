/**
 * The page of a public link that cannot open. A paused agency link (Crew view only, LC-7) is shown
 * to agency staff, who are outside the workspace: it says the link is not available right now and
 * whom to contact, never anything about the workspace's plan.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InactiveLink } from './inactive-link';

/** An en dash, an em dash, or two hyphens in a row: none may appear in copy. */
const DASHES = new RegExp('[\\u2013\\u2014]|-{2}');

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

describe('InactiveLink', () => {
  it('an inactive link asks for a new one', () => {
    const shown = text(renderToStaticMarkup(<InactiveLink what="agency link" />));
    expect(shown).toContain('This link is not active.');
    expect(shown).toContain('Ask the person who sent you this agency link for a new one.');
  });

  it('a paused agency link is neutral: not available right now, contact the company, no plan words', () => {
    const shown = text(renderToStaticMarkup(<InactiveLink what="agency link" paused />));
    expect(shown).toContain('This link is not available right now.');
    expect(shown).toContain('Contact the company that sent you this agency link.');
    expect(shown).not.toMatch(/plan|crew|workspace|paused|not active/i);
    expect(shown).not.toMatch(DASHES);
  });
});
