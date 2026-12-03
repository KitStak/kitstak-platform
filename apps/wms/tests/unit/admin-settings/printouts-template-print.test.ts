/**
 * Printing with the template picked in the print dialog (bug #12): a saved designer template
 * renders with its own layout (stock size, blocks) instead of the built-in 4x2 label.
 */
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import { blockDefaults, blockKeyOf, printoutDefaults, printoutSchema } from '@/lib/grid-defs/admin/printouts';
import { labelDocRecords } from '@/server/print/label-records';
import { renderPrint } from '@/server/print/render';
import { createPrintout, renderTemplatePrint } from '@/server/repositories/printouts';
import { createWorld, type World } from '../foundation/domain/fixtures';

const PRODUCT = {
  sku: 'DW-FP-M-18-6',
  barcode: '10850030628227',
  name: 'Flushable wipes 18ct, 6 pack',
  clientCode: 'DUDE',
  packType: 'Case',
  lotNumber: 'LOT-77',
  expiryDate: '2027-06-30',
  workOrderCode: 'WO1437',
  quantity: 130,
};

describe('labelDocRecords', () => {
  it('maps a product label record onto the designer record (SKU as the code)', () => {
    expect(labelDocRecords('product-label', [PRODUCT])).toEqual([
      {
        code: 'DW-FP-M-18-6',
        lines: [],
        clientName: 'DUDE',
        details: ['Flushable wipes 18ct, 6 pack', 'DUDE | Case'],
        lotNumber: 'LOT-77',
        expiryDate: '2027-06-30',
        workOrderCode: 'WO1437',
        quantity: 130,
      },
    ]);
  });
  it('maps location, LP and cart labels too', () => {
    expect(
      labelDocRecords('location-label', [{ code: 'A-01-03-2', warehouseCode: 'BNT1' }])?.[0],
    ).toMatchObject({
      code: 'A-01-03-2',
      details: ['BNT1'],
    });
    expect(labelDocRecords('lp-label', [{ number: 'LP000124', clientName: 'DUDE' }])?.[0]).toMatchObject({
      code: 'LP000124',
      clientName: 'DUDE',
    });
    expect(labelDocRecords('mobile-cart-label', [{ code: 'CART-07' }])?.[0]).toMatchObject({
      code: 'CART-07',
    });
  });
  it('has no mapping for documents (they print from orders)', () => {
    expect(labelDocRecords('packing-slip', [{}])).toBeNull();
  });
  it('rejects an invalid record the same way the built-in label does', () => {
    expect(() => labelDocRecords('product-label', [{ sku: '' }])).toThrow(/Record 1 is invalid/);
  });
});

describe('renderTemplatePrint', () => {
  let w: World;
  let auth: AuthContext;
  const actor = () => ({ userId: w.userId, source: 'Web' });

  const caseLabel = async (typeKey = 'product-label') => {
    const base = printoutDefaults(typeKey);
    const lot = { ...blockDefaults('field', 'lot001'), field: 'lotNumber', text: 'LOT ' };
    const wo = { ...blockDefaults('field', 'wo0001'), field: 'workOrderCode', text: 'WO ' };
    const layout = {
      ...base.layout,
      paper: '4x6' as const,
      blocks: [lot, wo],
      sections: [
        ...base.layout.sections,
        { key: blockKeyOf('lot001'), enabled: true },
        { key: blockKeyOf('wo0001'), enabled: true },
      ],
    };
    return (
      await createPrintout(
        w.db,
        auth,
        actor(),
        printoutSchema.parse({ ...base, name: 'KS-TEST Case Label 4x6', description: 'Case', layout }),
      )
    ).id;
  };

  beforeEach(async () => {
    w = await createWorld();
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    auth = {
      scope,
      viewScope: scope,
      permissions: new Set<string>(),
      restrictions: [],
      user: { id: w.userId },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
  });
  afterEach(() => w.close());

  it('prints the picked template on its own stock, one page per copy', async () => {
    const id = await caseLabel();
    const out = await renderTemplatePrint(w.db, id, {
      typeKey: 'product-label',
      records: [PRODUCT],
      options: { copies: 2 },
    });
    expect(out?.mime).toBe('application/pdf');
    const pdf = await PDFDocument.load(out!.bytes);
    expect(pdf.getPageCount()).toBe(2);
    const { width, height } = pdf.getPage(0).getSize();
    expect([width, height]).toEqual([288, 432]);

    const builtIn = await PDFDocument.load(
      (await renderPrint({ typeKey: 'product-label', records: [PRODUCT], options: { copies: 1 } })).bytes,
    );
    expect(builtIn.getPage(0).getSize()).toEqual({ width: 288, height: 144 });
  });

  it('fills the lot and work order fields (ZPL shows the printed text)', async () => {
    const id = await caseLabel();
    const out = await renderTemplatePrint(w.db, id, {
      typeKey: 'product-label',
      records: [PRODUCT],
      options: { copies: 1, format: 'zpl' },
    });
    const zpl = new TextDecoder().decode(out!.bytes);
    expect(zpl).toContain('LOT LOT-77');
    expect(zpl).toContain('WO WO1437');
  });

  it('refuses a template of another printout type', async () => {
    const id = await caseLabel('location-label');
    await expect(
      renderTemplatePrint(w.db, id, { typeKey: 'product-label', records: [PRODUCT], options: { copies: 1 } }),
    ).rejects.toThrow(/is a Location Label template/);
  });

  it('returns null for a document template so the built-in printout is used', async () => {
    const base = printoutDefaults('packing-slip');
    const { id } = await createPrintout(
      w.db,
      auth,
      actor(),
      printoutSchema.parse({ ...base, name: 'KS-TEST slip', description: 'Slip' }),
    );
    expect(
      await renderTemplatePrint(w.db, id, { typeKey: 'packing-slip', records: [{}], options: { copies: 1 } }),
    ).toBeNull();
  });
});
