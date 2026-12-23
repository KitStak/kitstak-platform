/**
 * The entity panel in the CRM (UX-09): one account with a section from each app that knows it. The server
 * decides which sections and actions this person gets, on each open; this only draws them.
 */
'use client';

import { useCallback, useRef } from 'react';
import { EntityPanel, useEntityPanel, type EntityPanelSection } from '@kitstak/ui/entity-panel';
import { Button } from '@/components/ui';
import { apiRequest } from '@/lib/api';
import { useOrgId } from '@/lib/hooks/org-context';

export const RECORD_PANEL_LABEL = 'See across apps';

interface AccountPanelData {
  readonly sections: readonly EntityPanelSection[];
  readonly actionLinks: Readonly<Record<string, string>>;
}

/** The button on an account's page that opens its panel. */
export function RecordPanelButton({ id, name }: { readonly id: string; readonly name: string }) {
  const orgId = useOrgId();
  const links = useRef<Readonly<Record<string, string>>>({});
  const load = useCallback(async () => {
    const data = await apiRequest<AccountPanelData>(`/crm/accounts/${encodeURIComponent(id)}/panel`, {
      orgId,
    });
    links.current = data.actionLinks;
    return data.sections;
  }, [id, orgId]);
  const panel = useEntityPanel(load);
  const actionHref = useCallback(
    (sectionId: string, actionId: string) => links.current[`${sectionId}/${actionId}`],
    [],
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
        subject={{ kind: 'Account', name }}
        state={panel.state}
        sections={panel.sections}
        actionHref={actionHref}
        data-testid="record-panel"
      />
    </>
  );
}
