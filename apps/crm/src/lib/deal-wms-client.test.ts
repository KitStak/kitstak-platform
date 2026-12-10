import { describe, expect, it } from 'vitest';
import { dealWmsClientParts, newWmsClientUrl } from './deal-wms-client';

describe('won deal WMS client line (F-29)', () => {
  it('links a new WMS client to the account', () => {
    expect(newWmsClientUrl('https://wms.kitstak.app/', 'a1b2')).toBe(
      'https://wms.kitstak.app/clients?new=1&crmAccount=a1b2',
    );
  });
  it('offers to add the client when none is linked', () => {
    expect(
      dealWmsClientParts({ show: true, client: null, accountName: 'Gripwell', newClientUrl: 'x' }),
    ).toEqual(['Won, no WMS client yet', 'Add client']);
  });
  it('names the linked client', () => {
    expect(
      dealWmsClientParts({
        show: true,
        client: { code: 'BGGLOW', name: 'BG Glow', url: 'x' },
        accountName: 'BG Glow',
        newClientUrl: null,
      }),
    ).toEqual(['WMS client BGGLOW']);
  });
});
