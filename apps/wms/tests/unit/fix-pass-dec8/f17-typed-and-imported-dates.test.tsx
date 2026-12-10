// @vitest-environment jsdom
/**
 * F-17: dates operators type or import were dropped.
 *  - PO import: the expected receiving date column was ignored and the PO date became the import
 *    date. The file's PO Date and Expected Receiving Date (also under the names people use, like
 *    "Planned Receiving Date") now land on the PO as that day in the warehouse's time zone.
 *  - Date fields (Edit order Scheduled pickup date, billing Calc. start date): a typed date only
 *    counted after leaving the field, and only as YYYY/MM/DD, so Save stayed disabled or the date
 *    did not save. A whole typed date now counts at once, also as 12/15/2026 or 12/15/2026 2:30 PM.
 */
import '../foundation-f4a/dom-shims';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthContext } from '@/server/auth/context';
import { handler as poImport } from '@/server/imports/handlers/purchase-orders';
import { PURCHASE_ORDER_COLUMNS } from '@/server/imports/columns/operations';
import { mapHeaders } from '@/server/imports/validate';
import { getPurchaseOrder } from '@/server/repositories/purchase-orders';
import { dayInZone } from '@/lib/grid-defs/receiving/po-schemas';
import { DatePicker, parseTypedDate } from '@/components/ui/date-picker';
import { DateTimePicker } from '@/components/ui/datetime-picker';
import { createWorld, type World } from '../foundation/domain/fixtures';

describe('F-17 PO import honors the file dates', () => {
  let w: World;
  let auth: AuthContext;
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

  const importCtx = () => ({
    db: w.db,
    auth,
    actor: { userId: w.userId, source: 'admin@test.io' },
    batchId: 'batch-f17',
    rowNumber: 1,
  });

  it('maps the common names of the expected receiving date and the PO date', () => {
    const m = mapHeaders(PURCHASE_ORDER_COLUMNS, [
      'PO Code',
      'Planned Receiving Date',
      'Purchase Order Date',
    ]).mapping;
    expect(m.get('expectedDate')).toBe('Planned Receiving Date');
    expect(m.get('poDate')).toBe('Purchase Order Date');
    expect(
      mapHeaders(PURCHASE_ORDER_COLUMNS, ['Expected Receiving Date *', 'PO Date']).mapping.get('poDate'),
    ).toBe('PO Date');
  });

  it('stores the PO date and expected receiving date as the days in the file (warehouse time)', async () => {
    const out = await poImport.apply(importCtx(), {
      poCode: 'KS-F17-1',
      clientCode: 'ACME',
      warehouseCode: 'MLT1',
      sku: 'MLT-WIDGET-01',
      quantity: 5,
      unitCost: 2,
      packType: 'Each',
      vendorName: 'F17 Vendor',
      poDate: '2026-11-20',
      expectedDate: '2026-12-15',
    });
    const po = await getPurchaseOrder(w.db, auth.scope, out.entityId as string);
    expect(dayInZone(po.poDate ?? '', 'America/Chicago')).toBe('2026-11-20');
    expect(dayInZone(po.plannedReceivingDate ?? '', 'America/Chicago')).toBe('2026-12-15');
  });

  it('uses the import date when the file has no PO date', async () => {
    const out = await poImport.apply(importCtx(), {
      poCode: 'KS-F17-2',
      clientCode: 'ACME',
      warehouseCode: 'MLT1',
      sku: 'MLT-WIDGET-01',
      quantity: 1,
      unitCost: 2,
      packType: 'Each',
      vendorName: 'F17 Vendor',
    });
    const po = await getPurchaseOrder(w.db, auth.scope, out.entityId as string);
    expect(Math.abs(Date.parse(po.poDate ?? '') - Date.now())).toBeLessThan(60_000);
    expect(po.plannedReceivingDate).toBeNull();
  });
});

describe('F-17 typed dates count without clicking the calendar', () => {
  it('reads the picker format and the way the app shows dates', () => {
    const at = (d: Date | null) =>
      d ? [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()] : null;
    expect(at(parseTypedDate('2026/12/15'))).toEqual([2026, 12, 15, 0, 0]);
    expect(at(parseTypedDate('12/15/2026'))).toEqual([2026, 12, 15, 0, 0]);
    expect(at(parseTypedDate('12/15/2026 2:30 PM'))).toEqual([2026, 12, 15, 14, 30]);
    expect(at(parseTypedDate('12/15/2026 12:05 am'))).toEqual([2026, 12, 15, 0, 5]);
    expect(at(parseTypedDate('15/12/2026', true))).toEqual([2026, 12, 15, 0, 0]);
    expect(parseTypedDate('13/15/2026')).toBeNull();
    expect(parseTypedDate('2/30/2026')).toBeNull();
    expect(parseTypedDate('12/15/20')).toBeNull();
  });

  it('a date typed into Calc. start date reaches the form before the field is left', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    function Harness() {
      const [value, setValue] = React.useState<Date | null>(null);
      return (
        <DatePicker
          aria-label="Calc. start date"
          value={value}
          onChange={(d) => {
            setValue(d);
            onChange(d);
          }}
        />
      );
    }
    render(<Harness />);
    const input = screen.getByRole('textbox', { name: 'Calc. start date' });
    await user.click(input);
    await user.type(input, '2027/01/01');
    expect(document.activeElement).toBe(input);
    const last = onChange.mock.calls.at(-1)?.[0] as Date;
    expect([last.getFullYear(), last.getMonth() + 1, last.getDate()]).toEqual([2027, 1, 1]);
  });

  it('a Scheduled pickup date typed as 12/15/2026 2:30 PM is kept', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DateTimePicker aria-label="Scheduled pickup date" value={null} onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'Scheduled pickup date' });
    await user.click(input);
    await user.type(input, '12/15/2026 2:30 PM');
    const last = onChange.mock.calls.at(-1)?.[0] as Date;
    expect([last.getMonth() + 1, last.getDate(), last.getHours(), last.getMinutes()]).toEqual([
      12, 15, 14, 30,
    ]);
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });
});
