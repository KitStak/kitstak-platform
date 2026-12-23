import { describe, expect, it } from 'vitest';
import { REPORTS, reportsFor } from './catalog';

const slugs = (has: { vendor1099: boolean; pulse: boolean }) => reportsFor(has).map((report) => report.slug);

describe('the reports a workspace is offered (UX-08)', () => {
  it('lists "Earned vs billed" only where Pulse can be read', () => {
    expect(slugs({ vendor1099: true, pulse: true })).toEqual(REPORTS.map((report) => report.slug));
    const alone = slugs({ vendor1099: true, pulse: false });
    expect(alone).not.toContain('earned-vs-billed');
    expect(alone).toHaveLength(REPORTS.length - 1);
  });

  it('keeps vendor totals for 1099 to people with the right to them', () => {
    expect(slugs({ vendor1099: false, pulse: true })).not.toContain('vendor-1099');
  });

  it('names no other KitStak app in what Ledger alone lists', () => {
    const text = JSON.stringify(reportsFor({ vendor1099: true, pulse: false }));
    expect(text).not.toMatch(/Pulse|Crew|WMS|CRM|Projects/);
  });
});
