/**
 * The project panel (UX-09): one project with a section from each app that knows it, opened from the
 * project's menu. The server decides which sections this person gets; this only draws them.
 */
'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { EntityPanel, useEntityPanel, type EntityPanelSection } from '@kitstak/ui/entity-panel';
import { apiGet, apiPath } from '@/lib/api-client';
import type { ProjectPanel } from '@/server/integrations/entity-panel/project';
import { panelActionHref } from './client-card';

/** `show` opens the panel for this project; `panel` is drawn once, beside whatever calls `show`. */
export function useProjectPanel(project: { readonly key: string; readonly name: string }): {
  readonly show: () => void;
  readonly panel: ReactNode;
} {
  const [sections, setSections] = useState<readonly EntityPanelSection[]>([]);
  const load = useCallback(async () => {
    const loaded = await apiGet<ProjectPanel>(apiPath(`projects/${encodeURIComponent(project.key)}/panel`));
    setSections(loaded.sections);
    return loaded.sections;
  }, [project.key]);
  const actionHref = useCallback(
    (sectionId: string, actionId: string) => panelActionHref(sections, sectionId, actionId),
    [sections],
  );
  const state = useEntityPanel(load);
  // Drawn from the first time it opens, so a list of projects does not carry a closed dialog for each.
  const [used, setUsed] = useState(false);
  const open = state.show;
  const show = useCallback(() => {
    setUsed(true);
    open();
  }, [open]);
  return {
    show,
    panel: !used ? null : (
      <EntityPanel
        open={state.open}
        onClose={state.close}
        subject={{ kind: 'Project', name: project.name, code: project.key }}
        state={state.state}
        sections={state.sections}
        actionHref={actionHref}
        data-testid="project-panel"
      />
    ),
  };
}
