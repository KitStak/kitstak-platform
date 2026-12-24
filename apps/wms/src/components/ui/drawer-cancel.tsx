'use client';

/**
 * How a form inside a Drawer leaves it (UX-01). The Drawer owns the one question about unsaved
 * changes; these let the form's Cancel ask it, and let a form tell the Drawer that something was typed.
 */
import * as React from 'react';
import { Button, type ButtonProps } from './button';

export interface DrawerForm {
  /** Something in the drawer is typed and not saved. */
  readonly dirty: boolean;
  /** Closes the way × does: with unsaved changes it asks first. */
  readonly close: () => void;
  /** One form's own word on whether it has unsaved changes. */
  readonly report: (form: string, dirty: boolean) => void;
}

/** Null outside a drawer, and inside a dialog opened from one: that dialog's Cancel closes the dialog. */
export const DrawerFormContext = React.createContext<DrawerForm | null>(null);

/**
 * Closes the drawer around this component the way its × does: with unsaved changes it asks first.
 * For the Cancel button of a form inside a `dirty` drawer.
 */
export function useDrawerClose(): () => void {
  const drawer = React.useContext(DrawerFormContext);
  if (!drawer) throw new Error('useDrawerClose needs a Drawer around it');
  return drawer.close;
}

/** What Cancel does: in a drawer with unsaved changes it asks, anywhere else it is `onCancel`. */
export function useDrawerCancel(onCancel: () => void): () => void {
  const drawer = React.useContext(DrawerFormContext);
  return () => (drawer?.dirty ? drawer.close() : onCancel());
}

/** Tells the drawer around this form that it has unsaved changes, for as long as the form is shown. */
export function useDrawerDirty(dirty: boolean): void {
  const form = React.useId();
  const report = React.useContext(DrawerFormContext)?.report;
  React.useEffect(() => {
    report?.(form, dirty);
    return () => report?.(form, false);
  }, [report, form, dirty]);
}

/** The Cancel button of a form in a drawer. */
export function DrawerCancel({
  onCancel,
  variant = 'secondary',
  children = 'Cancel',
  ...props
}: Omit<ButtonProps, 'onClick'> & { readonly onCancel: () => void }) {
  return (
    <Button type="button" variant={variant} onClick={useDrawerCancel(onCancel)} {...props}>
      {children}
    </Button>
  );
}
