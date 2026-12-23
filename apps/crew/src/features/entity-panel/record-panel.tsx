'use client';
/**
 * The entity panel in Crew (UX-09): one person or agency with a section from each app that knows it. The
 * server decides which sections this reader gets; this only asks for them on each open and draws them.
 */
import { useCallback } from 'react';
import { PanelRight } from 'lucide-react';
import { EntityPanel, useEntityPanel, type EntityPanelSection } from '@kitstak/ui/entity-panel';
import { Button } from '@/components/ui';
import { apiGet } from '@/lib/api-client';
import { routes } from '@/lib/routes';

export const RECORD_PANEL_LABEL = 'See across apps';

const KINDS = {
  employee: {
    kind: 'Employee',
    path: (id: string) => `/api/v1/people/${encodeURIComponent(id)}/panel`,
    manage: routes.person,
  },
  vendor: {
    kind: 'Vendor',
    path: (id: string) => `/api/v1/agencies/${encodeURIComponent(id)}/panel`,
    manage: routes.agency,
  },
} as const;

export interface RecordPanelTarget {
  readonly type: keyof typeof KINDS;
  readonly id: string;
  readonly name: string;
  readonly code?: string;
}

/** The "See across apps" button of a record page, with its panel. */
export function RecordPanelButton({ type, id, name, code }: RecordPanelTarget) {
  const load = useCallback(
    async () => (await apiGet<{ sections: readonly EntityPanelSection[] }>(KINDS[type].path(id))).sections,
    [type, id],
  );
  const panel = useEntityPanel(load);
  const actionHref = useCallback(
    (_sectionId: string, actionId: string) => (actionId === 'manage' ? KINDS[type].manage(id) : undefined),
    [type, id],
  );
  return (
    <>
      <Button
        variant="secondary"
        leadingIcon={<PanelRight aria-hidden />}
        aria-haspopup="dialog"
        onClick={panel.show}
        data-testid="record-panel-open"
      >
        {RECORD_PANEL_LABEL}
      </Button>
      <EntityPanel
        open={panel.open}
        onClose={panel.close}
        subject={{ kind: KINDS[type].kind, name, code }}
        state={panel.state}
        sections={panel.sections}
        actionHref={actionHref}
        data-testid="record-panel"
      />
    </>
  );
}
