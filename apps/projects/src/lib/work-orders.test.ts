import { describe, expect, it } from 'vitest';
import { countWorkOrders, rollupWorkOrders, workOrderId, type WorkOrderBuild } from './work-orders';

const today = '2026-12-10';
let next = 0;
function build(overrides: Partial<WorkOrderBuild> = {}): WorkOrderBuild {
  next += 1;
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    key: `MINT-${next}`,
    title: 'Mint kit',
    workOrderRef: null,
    splitFromId: null,
    variantId: null,
    variantName: null,
    plannedQty: 100,
    priorQty: 0,
    builtQty: 0,
    category: 'todo',
    statusName: 'Planned',
    held: false,
    holdReason: null,
    closedShort: false,
    buildDate: '2026-12-12',
    customerDueOn: null,
    ...overrides,
  };
}

describe('rollupWorkOrders', () => {
  it('rolls a split chain up once, without counting the moved quantity twice', () => {
    // A build of 1,000 with 400 done was split: the original keeps 400, the rest moved on.
    const original = build({ workOrderRef: 'WO-001', plannedQty: 400, priorQty: 400, category: 'done' });
    const rest = build({
      workOrderRef: 'WO-001',
      splitFromId: original.id,
      plannedQty: 600,
      builtQty: 350,
      category: 'in_progress',
    });
    const [row] = rollupWorkOrders([original, rest], today);
    expect(row).toMatchObject({
      number: 'WO-001',
      ordered: 1000,
      prior: 400,
      newQty: 350,
      completed: 750,
      remaining: 250,
      percent: 75,
      status: 'building',
      tone: 'good',
    });
  });

  it('groups builds without a number by the first build of their split chain', () => {
    const first = build({ plannedQty: 50, builtQty: 50, category: 'done' });
    const second = build({ splitFromId: first.id, plannedQty: 30 });
    const other = build();
    const rows = rollupWorkOrders([first, second, other], today);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.buildIds.includes(second.id))?.id).toBe(workOrderId(null, first.id));
  });

  it('matches work order numbers without regard to case or spaces', () => {
    const rows = rollupWorkOrders(
      [build({ workOrderRef: 'wo-7' }), build({ workOrderRef: ' WO-7 ' })],
      today,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ordered).toBe(200);
  });

  it('marks holds, late orders and closed short orders, and leaves cancelled builds out', () => {
    const rows = rollupWorkOrders(
      [
        build({ workOrderRef: 'HOLD', held: true, holdReason: 'Waiting on film' }),
        build({ workOrderRef: 'PAUSED', statusName: 'On hold' }),
        build({ workOrderRef: 'LATE', buildDate: '2026-12-01', priorQty: 10 }),
        build({ workOrderRef: 'DUE', customerDueOn: '2026-12-09', buildDate: '2026-12-20' }),
        build({ workOrderRef: 'SHORT', category: 'done', builtQty: 80, closedShort: true }),
        build({ workOrderRef: 'GONE', category: 'cancelled' }),
      ],
      today,
    );
    const by = (n: string) => rows.find((r) => r.number === n);
    expect(by('HOLD')).toMatchObject({ status: 'hold', tone: 'risk', holdReason: 'Waiting on film' });
    expect(by('PAUSED')?.status).toBe('hold');
    expect(by('LATE')).toMatchObject({ late: true, tone: 'risk', percent: 10 });
    expect(by('DUE')).toMatchObject({ late: true, hasCustomerDate: true, dueDate: '2026-12-09' });
    expect(by('SHORT')).toMatchObject({ status: 'short', remaining: 0 });
    expect(by('GONE')).toBeUndefined();
    expect(rows.at(-1)?.number).toBe('SHORT');
    expect(countWorkOrders(rows)).toEqual({ open: 4, completed: 1, held: 2, late: 2 });
  });

  it('never counts output past the order as completed', () => {
    const [row] = rollupWorkOrders([build({ plannedQty: 10, builtQty: 15, category: 'done' })], today);
    expect(row).toMatchObject({ completed: 10, percent: 100, status: 'done', tone: 'good' });
  });
});
