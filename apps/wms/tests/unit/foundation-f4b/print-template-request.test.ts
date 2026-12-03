/** Bug #12: the print dialog sends the template you pick, so the server can print its layout. */
import { describe, expect, it } from 'vitest';
import { printRequestBody } from '@/components/shared/print-options-modal';

const RECORDS = [{ sku: 'DW-FP-M-18-6', barcode: '10850030628227' }];
const saved = {
  id: '0b9f3c1e-6a2d-4a8e-9f51-3c2d7e8a1b40',
  typeKey: 'product-label',
  name: 'DUDE Case Label 4x6',
  isDefault: false,
  allClients: true,
};

describe('printRequestBody', () => {
  it('sends the id of a saved template', () => {
    expect(printRequestBody(saved, RECORDS, { copies: 3 })).toEqual({
      typeKey: 'product-label',
      templateId: saved.id,
      records: RECORDS,
      options: { copies: 3 },
    });
  });
  it('leaves the id out for the default template and the catalog fallback', () => {
    expect(printRequestBody({ ...saved, isDefault: true }, RECORDS, { copies: 1 })).not.toHaveProperty(
      'templateId',
    );
    expect(
      printRequestBody({ ...saved, id: 'default:product-label', isDefault: false }, RECORDS, { copies: 1 }),
    ).not.toHaveProperty('templateId');
  });
});
