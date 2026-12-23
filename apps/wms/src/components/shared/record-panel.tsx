/**
 * The entity panel in the WMS (UX-09): one product, vendor or warehouse with a section from each app that
 * knows it. The server decides which sections this person gets; this only draws them.
 */
'use client';

import * as React from 'react';
import { EntityPanel, useEntityPanel, type EntityPanelSection } from '@kitstak/ui/entity-panel';
import { apiFetch } from '@/lib/api-client';

export const RECORD_PANEL_LABEL = 'See across apps';

const KINDS = {
  product: { path: 'products', kind: 'Product' },
  vendor: { path: 'vendors', kind: 'Vendor' },
  facility: { path: 'warehouses', kind: 'Warehouse' },
} as const;

export interface RecordPanelTarget {
  readonly type: keyof typeof KINDS;
  readonly id: string;
  readonly name: string;
  readonly code?: string;
}

/** `show(target)` opens the panel for a record; `panel` is drawn once on the page. */
export function useRecordPanel(): {
  readonly show: (target: RecordPanelTarget) => void;
  readonly panel: React.ReactNode;
} {
  const [target, setTarget] = React.useState<RecordPanelTarget | null>(null);
  const load = React.useCallback(async () => {
    if (!target) return [];
    const data = await apiFetch<{ sections: readonly EntityPanelSection[] }>(
      `/api/${KINDS[target.type].path}/${encodeURIComponent(target.id)}/panel`,
    );
    return data.sections;
  }, [target]);
  const state = useEntityPanel(load);
  const open = state.show;
  // Open after the target is set, so the request is for the record that was picked.
  React.useEffect(() => {
    if (target) open();
  }, [target, open]);
  // From the sections the panel accepted, so a late answer for another record never supplies the link.
  const shown = state.sections;
  const actionHref = React.useCallback(
    (sectionId: string, actionId: string) =>
      actionId === 'edit' ? shown.find((section) => section.id === sectionId)?.content?.href : undefined,
    [shown],
  );
  return {
    show: setTarget,
    panel: target ? (
      <EntityPanel
        open={state.open}
        onClose={() => {
          state.close();
          setTarget(null);
        }}
        subject={{ kind: KINDS[target.type].kind, name: target.name, code: target.code }}
        state={state.state}
        sections={state.sections}
        actionHref={actionHref}
        data-testid="record-panel"
      />
    ) : null,
  };
}
