import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MoneyHeadlineText, homeSubtitle } from './money-headline';

/** DYN-14: "You owe" on Money home is drawn only for a person who may read bills. */
const aging = { openCents: '120000', creditsCents: '0', totalCents: '120000', pastDueCents: '0' };
const text = (youOweCents: string | null, dueSoonCents: string | null) =>
  renderToStaticMarkup(
    <MoneyHeadlineText aging={aging} youOweCents={youOweCents} dueSoonCents={dueSoonCents} />,
  )
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

describe('the Money home headline', () => {
  it('says what you owe to a person who reads bills', () => {
    expect(text('45000', '5000')).toBe(
      'Customers owe you $1,200.00 on open invoices. You owe $450.00 in bills dated through today, $50.00 due in the next 7 days.',
    );
    expect(text('0', null)).toContain('You owe $0.00 in bills dated through today.');
    expect(homeSubtitle(true)).toContain('what you owe');
  });

  it('stops after the customers for a person who does not', () => {
    expect(text(null, null)).toBe('Customers owe you $1,200.00 on open invoices.');
    expect(homeSubtitle(false)).not.toContain('you owe,');
  });

  it('is what the page draws, from the number the server allowed', () => {
    const page = readFileSync(path.resolve(import.meta.dirname, '../../app/(app)/page.tsx'), 'utf8');
    expect(page).toMatch(/<MoneyHeadlineText[^>]*youOweCents=\{headline\.youOweCents\}/);
    expect(page).not.toContain('You owe');
  });
});
