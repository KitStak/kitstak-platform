/**
 * The entity panel in Ledger (UX-09): one customer or vendor with a section from each app that knows them.
 * The server decides which sections this person gets, on each open; this only draws them.
 */
'use client';

import { useCallback } from 'react';
import { EntityPanel, useEntityPanel, type EntityPanelSection } from '@kitstak/ui/entity-panel';
import { Button } from '@/components/ui/button';
import { apiGet, apiPath } from '@/lib/api-client';
import { routes } from '@/lib/routes';

export const RECORD_PANEL_LABEL = 'See across apps';

const KINDS = {
  customer: { path: 'customers', kind: 'Customer' },
  vendor: { path: 'vendors', kind: 'Vendor' },
} as const;

export interface RecordPanelTarget {
  readonly type: keyof typeof KINDS;
  readonly id: string;
  readonly name: string;
  readonly code?: string;
  readonly status?: string;
}

/** Where a panel action goes: a Ledger page, which checks the person again. Any other action is not offered. */
export function panelActionHref(
  target: Pick<RecordPanelTarget, 'type' | 'id'>,
  sectionId: string,
  actionId: string,
): string | undefined {
  const id = encodeURIComponent(target.id);
  if (target.type === 'customer' && sectionId === 'ledger.customer.financials' && actionId === 'invoice')
    return `${routes.newInvoice()}?customer=${id}`;
  if (target.type === 'vendor' && sectionId === 'ledger.vendor.payables' && actionId === 'bill')
    return `${routes.newBill()}?vendor=${id}`;
  return undefined;
}

/** The button on a record's page that opens its panel. */
export function RecordPanelButton({ target }: { readonly target: RecordPanelTarget }) {
  const { type, id } = target;
  const load = useCallback(async () => {
    const data = await apiGet<{ sections: readonly EntityPanelSection[] }>(
      apiPath(`${KINDS[type].path}/${encodeURIComponent(id)}/panel`),
    );
    return data.sections;
  }, [type, id]);
  const panel = useEntityPanel(load);
  const actionHref = useCallback(
    (sectionId: string, actionId: string) => panelActionHref({ type, id }, sectionId, actionId),
    [type, id],
  );
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        aria-haspopup="dialog"
        onClick={panel.show}
        data-testid="record-panel-open"
      >
        {RECORD_PANEL_LABEL}
      </Button>
      <EntityPanel
        open={panel.open}
        onClose={panel.close}
        subject={{ kind: KINDS[type].kind, name: target.name, code: target.code, status: target.status }}
        state={panel.state}
        sections={panel.sections}
        actionHref={actionHref}
        data-testid="record-panel"
      />
    </>
  );
}
