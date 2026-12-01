import { describe, expect, it } from 'vitest';
import { isNavPage, nearestNavPage, trailFor } from '@/config/breadcrumb-trail';
import { breadcrumbsFor, ROUTE_PATTERNS } from '@/config/route-registry';

describe('breadcrumb trail', () => {
  it('knows nav pages and tab pages', () => {
    expect(isNavPage('/orders')).toBe(true);
    expect(isNavPage('/orders/')).toBe(true);
    expect(isNavPage('/receiving/putaway')).toBe(true);
    expect(isNavPage('/account/profile')).toBe(true);
    expect(isNavPage('/orders/abc')).toBe(false);
    expect(isNavPage(null)).toBe(false);
  });

  it('draws nothing on pages the navigation links to', () => {
    for (const path of ['/orders', '/receiving/putaway', '/automation/algorithms/putaway', '/settings/users'])
      expect(trailFor(breadcrumbsFor(path), path)).toEqual([]);
  });

  it('keeps the linked parents of a record and drops section names', () => {
    expect(trailFor(breadcrumbsFor('/orders/abc', 'SO1'), '/orders/abc')).toEqual([
      { label: 'Shipment orders', href: '/orders' },
      { label: 'SO1' },
    ]);
  });

  it('falls back to the nearest list in the address, then to Home', () => {
    expect(trailFor([{ label: 'Settings' }, { label: 'Custom fields' }], '/settings/custom-fields')).toEqual([
      { label: 'Settings overview', href: '/settings' },
      { label: 'Custom fields' },
    ]);
    expect(nearestNavPage('/counts/scan')).toEqual({ label: 'Count plans', href: '/counts' });
    expect(nearestNavPage('/imports/orders')).toEqual({ label: 'Home', href: '/dashboard' });
    expect(trailFor([], '/imports')).toEqual([{ label: 'Home', href: '/dashboard' }]);
  });

  it('gives every registered route that is not a nav or tab page a way back', () => {
    const paths = ROUTE_PATTERNS.map((pattern) => pattern.replace(/\[[^\]]+\]/g, 'x'));
    const nested = paths.filter((path) => !isNavPage(path));
    expect(nested.length).toBeGreaterThan(20);
    const stuck = nested.filter((path) => {
      const trail = trailFor(breadcrumbsFor(path), path);
      return trail.length < 2 || !trail.slice(0, -1).some((crumb) => crumb.href && crumb.href !== path);
    });
    expect(stuck).toEqual([]);
  });
});
