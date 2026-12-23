/**
 * The entity panel in Pulse (UX-09): one client with a section from each app that knows them. The server
 * decides which sections this person gets, on each open; this only draws them.
 */
'use client';

import { useCallback } from 'react';
import { EntityPanel, useEntityPanel, type EntityPanelSection } from '@kitstak/ui/entity-panel';
import { Button } from '@/components/ui/button';
import { apiGet, apiPath } from '@/lib/api-client';
import { ledgerNewInvoiceHref } from '@/lib/ledger-link';

export const RECORD_PANEL_LABEL = 'See across apps';

export interface ClientPanelTarget {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly status?: string;
  readonly coreCustomerId: string | null;
}

/** Where a panel action goes: the page of the app that owns it, which checks the person again. */
export function panelActionHref(
  target: Pick<ClientPanelTarget, 'coreCustomerId'>,
  sectionId: string,
  actionId: string,
): string | undefined {
  if (sectionId === 'ledger.customer.financials' && actionId === 'invoice' && target.coreCustomerId)
    return ledgerNewInvoiceHref(target.coreCustomerId);
  return undefined;
}

/** The button on a client's page that opens its panel. */
export function RecordPanelButton({ target }: { readonly target: ClientPanelTarget }) {
  const { id, coreCustomerId } = target;
  const load = useCallback(async () => {
    const data = await apiGet<{ sections: readonly EntityPanelSection[] }>(
      apiPath(`clients/${encodeURIComponent(id)}/panel`),
    );
    return data.sections;
  }, [id]);
  const panel = useEntityPanel(load);
  const actionHref = useCallback(
    (sectionId: string, actionId: string) => panelActionHref({ coreCustomerId }, sectionId, actionId),
    [coreCustomerId],
  );
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-haspopup="dialog"
        onClick={panel.show}
        data-testid="record-panel-open"
      >
        {RECORD_PANEL_LABEL}
      </Button>
      <EntityPanel
        open={panel.open}
        onClose={panel.close}
        subject={{ kind: 'Client', name: target.name, code: target.code, status: target.status }}
        state={panel.state}
        sections={panel.sections}
        actionHref={actionHref}
        data-testid="record-panel"
      />
    </>
  );
}
