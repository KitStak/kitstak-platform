/**
 * The KitStak Ledger row in the WMS app switcher (docs/ledger/SPEC.md 9.7): shown only when the shell
 * says the preview gate lets the org in and Ledger is set up, the same way the Crew row is.
 */
import { describe, expect, it } from 'vitest';
import { appSwitcherRow } from '@kitstak/ui/app-switcher';
import { switcherUrls } from '@/components/layout/switcher-urls';

const BASE = { portal: 'http://portal.test', crm: 'http://crm.test', wms: 'http://wms.test', projects: 'http://projects.test', pulse: 'http://pulse.test' };
const ORIGINS = { crew: 'http://crew.test', ledger: 'http://ledger.test' };

describe('WMS app switcher, Ledger row', () => {
  it('adds the Ledger origin when the shell turned Ledger on', () => {
    const urls = switcherUrls(BASE, { crew: false, ledger: true }, ORIGINS);
    expect(urls.ledger).toBe('http://ledger.test');
    expect(urls.crew).toBeUndefined();
    const row = appSwitcherRow({ id: 'ledger', name: 'KitStak Ledger' }, { current: 'wms', urls, entitled: { crm: true, wms: true, projects: true, ledger: true } });
    expect(row).toMatchObject({ locked: false, href: 'http://ledger.test' });
  });

  it('leaves the Ledger row out when the gate is shut or Ledger is not set up', () => {
    expect(switcherUrls(BASE, { crew: true, ledger: false }, ORIGINS)).not.toHaveProperty('ledger');
    expect(switcherUrls(BASE, undefined, ORIGINS)).toEqual(BASE);
  });
});
