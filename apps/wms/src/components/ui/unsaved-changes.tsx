'use client';

import * as React from 'react';
import { AlertTriangle } from 'lucide-react';
import { useBeforeUnload, useNavigationGuard } from '@/lib/use-unsaved-changes';
import { ConfirmDialog } from './confirm-dialog';

export const UNSAVED_TITLE = 'You have unsaved changes';
export const UNSAVED_DESCRIPTION =
  'If you leave now, the changes you made will be lost. Do you want to leave?';

/** Red-header guard (0.3): "Leave" is the destructive danger action; "Stay" has focus. */
export function UnsavedChangesDialog({
  open,
  onStay,
  onLeave,
  description = UNSAVED_DESCRIPTION,
  leaveLabel = 'Leave',
}: {
  readonly open: boolean;
  readonly onStay: () => void;
  readonly onLeave: () => void;
  readonly description?: string;
  readonly leaveLabel?: string;
}) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onStay();
      }}
      variant="danger"
      icon={AlertTriangle}
      title={UNSAVED_TITLE}
      description={description}
      cancelLabel="Stay"
      confirmLabel={leaveLabel}
      onConfirm={onLeave}
    />
  );
}

export const UNSAVED_ROW_DESCRIPTION =
  'This row is not added yet. If you close now, what you entered here is lost. Select Save to add it.';

/**
 * F-83: an add / edit row modal holding input that is not added yet. Closing it (Cancel, ×,
 * Escape or a click outside) asks with the app's unsaved-changes dialog instead of dropping the
 * row, and a reload or tab close while it is open gets the browser prompt. Pass
 * `requestOpenChange` to the modal's `Dialog` and its Cancel button, and render `guard`.
 */
export function useUnsavedRowClose(
  open: boolean,
  dirty: boolean,
  onOpenChange: (open: boolean) => void,
): { readonly requestOpenChange: (open: boolean) => void; readonly guard: React.ReactNode } {
  const [confirm, setConfirm] = React.useState(false);
  useBeforeUnload(open && dirty);
  const requestOpenChange = (next: boolean) => {
    if (!next && dirty) {
      setConfirm(true);
      return;
    }
    onOpenChange(next);
  };
  const guard = (
    <UnsavedChangesDialog
      open={open && confirm}
      description={UNSAVED_ROW_DESCRIPTION}
      leaveLabel="Discard row"
      onStay={() => setConfirm(false)}
      onLeave={() => {
        setConfirm(false);
        onOpenChange(false);
      }}
    />
  );
  return { requestOpenChange, guard };
}

/** Mount inside any dirty form/page: blocks reloads and in-app link navigation. */
export function UnsavedChangesGuard({ when }: { readonly when: boolean }) {
  useBeforeUnload(when);
  const guard = useNavigationGuard(when);
  return (
    <UnsavedChangesDialog open={guard.pendingHref !== null} onStay={guard.cancel} onLeave={guard.proceed} />
  );
}
