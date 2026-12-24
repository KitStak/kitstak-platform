/**
 * The entity panel in the WMS (UX-09): one product, vendor, warehouse or client with a section from each app that
 * knows it. The server decides which sections this person gets; this only draws them.
 */
'use client';

import * as React from 'react';
import { PanelRight } from 'lucide-react';
import { EntityPanel, useEntityPanel, type EntityPanelSection } from '@kitstak/ui/entity-panel';
import { apiFetch } from '@/lib/api-client';
import { useMe } from '@/lib/permissions-client';

export const RECORD_PANEL_LABEL = 'See across apps';

const KINDS = {
  product: { path: 'products', kind: 'Product' },
  vendor: { path: 'vendors', kind: 'Vendor' },
  facility: { path: 'warehouses', kind: 'Warehouse' },
  customer: { path: 'clients', kind: 'Client' },
} as const;

export interface RecordPanelTarget {
  readonly type: keyof typeof KINDS;
  readonly id: string;
  readonly name: string;
  readonly code?: string;
}

const recordKey = (target: RecordPanelTarget) => `${target.type}/${target.id}`;

/** The row menu entry for a record, or none when the server says this person gets no section for its type. */
export function recordPanelAction(
  types: readonly string[] | undefined,
  target: RecordPanelTarget,
  show: (target: RecordPanelTarget) => void,
) {
  return types?.includes(target.type)
    ? [{ key: 'panel', label: RECORD_PANEL_LABEL, icon: PanelRight, onSelect: () => show(target) }]
    : [];
}

/** `action(target)` is the row menu entry, `show(target)` opens the panel; `panel` is drawn once on the page. */
export function useRecordPanel(): {
  readonly action: (target: RecordPanelTarget) => ReturnType<typeof recordPanelAction>;
  readonly show: (target: RecordPanelTarget) => void;
  readonly panel: React.ReactNode;
} {
  const types = useMe().data?.data.recordPanels;
  const [target, setTarget] = React.useState<RecordPanelTarget | null>(null);
  // Kept per record, so a late answer for another record never supplies a link.
  const links = React.useRef(new Map<string, Readonly<Record<string, string>>>());
  const load = React.useCallback(async () => {
    if (!target) return [];
    const data = await apiFetch<{
      sections: readonly EntityPanelSection[];
      actionLinks?: Readonly<Record<string, string>>;
    }>(`/api/${KINDS[target.type].path}/${encodeURIComponent(target.id)}/panel`);
    links.current.set(recordKey(target), data.actionLinks ?? {});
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
      (target && links.current.get(recordKey(target))?.[`${sectionId}/${actionId}`]) ??
      (actionId === 'edit' ? shown.find((section) => section.id === sectionId)?.content?.href : undefined),
    [shown, target],
  );
  return {
    action: (record) => recordPanelAction(types, record, setTarget),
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
