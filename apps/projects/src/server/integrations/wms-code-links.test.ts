import { describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import { resolveWmsCodes, wmsCodesIn } from './wms-code-links';

vi.mock('./wms', () => ({
  findWmsRecordsByCode: vi.fn(async (_ctx: unknown, type: string, codes: readonly string[]) => {
    const known: Record<string, string> = { SO000001: 'order-1', PO002240: 'receipt-2240' };
    return new Map(
      codes
        .filter((code) => known[code])
        .map((code) => [code, { type, id: known[code], code, title: code, status: null, url: '' }]),
    );
  }),
}));

const ctx = {
  orgId: 'org',
  orgSlug: 'acme',
  userId: 'u',
  userName: 'Form',
  orgRole: 'owner',
  actorKind: 'system',
} as DomainContext;

describe('wmsCodesIn', () => {
  it('finds the codes in form answers, written the way WMS writes them', () => {
    expect(
      wmsCodesIn(['Damaged box', 'Order so1 came in short, see PO2240']).map((match) => [
        match.code,
        match.type,
      ]),
    ).toEqual([
      ['SO000001', 'wms_order'],
      ['PO002240', 'wms_receipt'],
    ]);
  });

  it('keeps each code once across answers', () => {
    expect(wmsCodesIn(['SO000001', 'About SO000001 again']).map((match) => match.code)).toEqual(['SO000001']);
  });

  it('stops at the limit', () => {
    expect(wmsCodesIn(['SO1 SO2 SO3', 'SO4 SO5 SO6'], 4).map((match) => match.code)).toEqual([
      'SO000001',
      'SO000002',
      'SO000003',
      'SO000004',
    ]);
  });

  it('finds nothing in text without codes', () => {
    expect(wmsCodesIn(['Solo order 12', ''])).toEqual([]);
  });
});

describe('resolveWmsCodes', () => {
  it('links the codes the warehouse knows, in the order they were written, and skips the rest', async () => {
    const targets = await resolveWmsCodes(ctx, wmsCodesIn(['PO2240 and SO000009', 'SO000001']));
    expect(targets).toEqual([
      { targetType: 'wms_receipt', targetId: 'receipt-2240', code: 'PO002240' },
      { targetType: 'wms_order', targetId: 'order-1', code: 'SO000001' },
    ]);
  });
});
