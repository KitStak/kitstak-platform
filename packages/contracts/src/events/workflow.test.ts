import { expect, it } from 'vitest';
import { registry, workflowContracts } from './registry';
const key = crypto.randomUUID(),
  day = '2026-12-14',
  now = day + 'T00:00:00Z';
const cases = [
  [
    'work_order.released.v1',
    'wms',
    {
      workOrderId: key,
      code: 'WO',
      buildId: null,
      customerId: key,
      kitItemId: key,
      quantity: 1,
      warehouseId: key,
      dueOn: null,
    },
  ],
  [
    'production.completed.v1',
    'projects',
    { programId: key, buildId: key, variantId: key, unitsBuilt: 1, workDate: day, workOrderId: null },
  ],
  [
    'inventory.received.v1',
    'wms',
    {
      receiptId: key,
      purchaseOrderId: key,
      customerId: key,
      lines: [{ itemId: key, expected: 1, received: 1, damaged: 0 }],
      receivedAt: now,
    },
  ],
  [
    'shipment.confirmed.v1',
    'wms',
    {
      shipmentOrderId: key,
      customerId: key,
      shippedAt: now,
      carrier: null,
      tracking: null,
      units: 1,
      labelCostCents: null,
      currency: 'USD',
    },
  ],
  [
    'time_entry.approved.v1',
    'crew',
    {
      siteId: key,
      weekStart: day,
      entries: [
        {
          personId: key,
          workDate: day,
          laborClassId: null,
          jobId: null,
          regular: 800,
          overtime: 0,
          doubleTime: 0,
        },
      ],
    },
  ],
  [
    'invoice.paid.v1',
    'ledger',
    {
      invoiceId: key,
      customerId: key,
      amountPaidCents: '100',
      balanceCents: '0',
      currency: 'USD',
      paidAt: now,
      sourceRefs: [],
    },
  ],
  ['deal.won.v1', 'crm', { dealId: key, boardId: key, customerId: null }],
] as const;
for (const [type, source, payload] of cases) {
  const contract = workflowContracts[type];
  const event = {
    type,
    source,
    payload,
    eventId: crypto.randomUUID(),
    tenantId: crypto.randomUUID(),
    actorId: null,
    entityType: type.split('.')[0],
    entityId: type === 'time_entry.approved.v1' ? key + ':' + day : key,
    occurredAt: now,
    entityVersion: 1,
  };
  it(type + ' binds the publisher, version, tenant and owner identity', () => {
    expect(contract.source).toBe(source);
    expect(contract.schema.parse(event)).toEqual(event);
    for (const patch of [
      { entityId: crypto.randomUUID() },
      { source: 'portal' },
      { tenantId: '' },
      { type: type + '2' },
      { payload: { ...payload, privateNotes: 'no' } },
    ]) {
      expect(contract.schema.safeParse({ ...event, ...patch }).success).toBe(false);
    }
  });
  if (type === 'invoice.paid.v1')
    it('keeps cents exact', () => {
      expect(
        contract.schema.safeParse({
          ...event,
          payload: { ...payload, amountPaidCents: '9223372036854775807' },
        }).success,
      ).toBe(true);
      for (const amountPaidCents of [1.5, 1, '-1', '01', '1.01', '9223372036854775808'])
        expect(
          contract.schema.safeParse({ ...event, payload: { ...payload, amountPaidCents } }).success,
        ).toBe(false);
    });
  if (type === 'time_entry.approved.v1')
    it('rejects time outside the approved week', () => {
      expect(
        contract.schema.safeParse({
          ...event,
          payload: { ...payload, entries: [{ ...payload.entries[0], workDate: '2026-12-21' }] },
        }).success,
      ).toBe(false);
    });
}
it('keeps proposed workflow routes separate from live bills', () => {
  expect(Object.keys(workflowContracts).filter((k) => Object.hasOwn(registry, k))).toEqual([]);
});
