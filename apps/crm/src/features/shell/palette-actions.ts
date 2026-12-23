/**
 * The "Actions" rows of the command palette this person is offered, in order (UX-04). The palette
 * draws what this returns, so an action cannot be shown to someone who lacks its right. In view only
 * the rows stay, as in the rest of the shell: the create store, the invite panel and the import path
 * say why nothing opens (app-shell.tsx). Pure module: icons and handlers live in the palette.
 */
import type { Permission } from '@/server/rbac/permissions';

const ACTIONS = [
  { id: 'new-board', needs: 'board:create' },
  { id: 'import', needs: 'data:import' },
  { id: 'invite', needs: 'member:invite' },
  { id: 'theme', needs: null },
  { id: 'sidebar', needs: null },
  { id: 'shortcuts', needs: null },
] as const satisfies readonly { readonly id: string; readonly needs: Permission | null }[];

export type PaletteActionId = (typeof ACTIONS)[number]['id'];

/** `hasWorkspace`: a workspace is open, which a new board goes into. */
export function paletteActionsFor(
  permissions: readonly Permission[],
  hasWorkspace: boolean,
): readonly PaletteActionId[] {
  return ACTIONS.filter(
    (action) =>
      (action.needs === null || permissions.includes(action.needs)) &&
      (action.id !== 'new-board' || hasWorkspace),
  ).map((action) => action.id);
}
