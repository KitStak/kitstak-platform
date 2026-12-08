// @vitest-environment jsdom
/**
 * F-59: `/fulfillment/orders` returned a 404, and the Fulfillment dropdown did not open. The menu opened
 * on hover after the 150 ms hover intent, and the click that followed toggled it shut again.
 */
import '../foundation-f4a/dom-shims';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
}));

import { NAV_MENUS } from '@/config/nav-config';
import { MegaMenuBar, MENU_OPEN_DELAY_MS } from '@/components/layout/mega-menu';
import nextConfig, { FULFILLMENT_REDIRECTS } from '../../../next.config';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Fulfillment menu (F-59)', () => {
  it('stays open when the trigger is clicked after hover opened it', async () => {
    const user = userEvent.setup();
    render(<MegaMenuBar menus={NAV_MENUS} dashboardHref="/dashboard" />);
    const trigger = within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', {
      name: 'Fulfillment',
    });
    await user.hover(trigger);
    await wait(MENU_OPEN_DELAY_MS + 100);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(await screen.findByRole('region', { name: 'Outbound' })).toBeTruthy();
    // A second click still closes it.
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens and closes with clicks alone', async () => {
    const user = userEvent.setup();
    render(<MegaMenuBar menus={NAV_MENUS} dashboardHref="/dashboard" />);
    const trigger = within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', {
      name: 'Fulfillment',
    });
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await wait(MENU_OPEN_DELAY_MS + 100);
    await user.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('/fulfillment redirects (F-59)', () => {
  it('sends /fulfillment and /fulfillment/orders to Shipment orders', async () => {
    const rules = (await nextConfig.redirects?.()) ?? [];
    for (const r of FULFILLMENT_REDIRECTS) expect(rules).toContainEqual(r);
    const to = (source: string) => FULFILLMENT_REDIRECTS.find((r) => r.source === source)?.destination;
    expect(to('/fulfillment')).toBe('/orders');
    expect(to('/fulfillment/orders')).toBe('/orders');
    expect(to('/fulfillment/orders/:path*')).toBe('/orders/:path*');
  });
});
