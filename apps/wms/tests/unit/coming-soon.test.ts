/**
 * UX-08: a working screen offers what works. No WMS screen lists a feature that is not built as
 * "Coming soon"; it is added to the screen when it ships.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogGroups } from '@/components/integrations/catalog/catalog-groups';
import { INTEGRATION_CATALOG, isConnectable } from '@/lib/channel-catalog';
import { SO_TYPE_FLAGS_ENFORCED, soTypeFlagSections } from '@/lib/grid-defs/admin/lookups';

const SRC = path.resolve(import.meta.dirname, '../../src');

describe('screens offer only what works (UX-08)', () => {
  it('has no "Coming soon" label', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(100);
    const found = files.filter((f) => /coming soon/i.test(readFileSync(path.join(SRC, f), 'utf8')));
    expect(found).toEqual([]);
  });

  it('lists only the order behaviours that work', () => {
    const keys = soTypeFlagSections([]).flatMap((section) => section.flags.map((f) => f.key));
    expect(keys.sort()).toEqual([...SO_TYPE_FLAGS_ENFORCED].sort());
    expect(soTypeFlagSections([]).every((section) => section.flags.length > 0)).toBe(true);
  });

  it('still shows a behaviour that was switched on earlier', () => {
    const picking = soTypeFlagSections(['allowLotSwap']).find((section) => section.title === 'Picking');
    expect(picking?.flags.map((f) => f.key)).toEqual(['allowLotSwap']);
  });

  it('lists every integration that can be connected and no other, but keeps a connected one', () => {
    const card = (connected: number) =>
      INTEGRATION_CATALOG.map((entry) => ({ ...entry, connected, hasLiveApi: false, liveVerified: false }));
    const listed = (connected: number) =>
      catalogGroups(card(connected)).flatMap((g) => g.cards.map((c) => c.key));
    expect(listed(0).sort()).toEqual(
      INTEGRATION_CATALOG.filter(isConnectable)
        .map((e) => e.key)
        .sort(),
    );
    expect(listed(0)).not.toContain('squarespace');
    expect(listed(1)).toContain('squarespace');
  });
});
