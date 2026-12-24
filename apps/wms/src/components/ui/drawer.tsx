'use client';

/**
 * Right sheet (BUILD_PLAN F4.2) at 35 / 45 / 60 % width with a sticky footer.
 * When `dirty`, or when a form in it says so (`useDrawerDirty`), every close path (X, Esc, overlay
 * click, the form's own Cancel through `DrawerCancel` or `SubmitBar`,
 * in-app navigation and reload) asks "You have unsaved changes!… No / Leave" first.
 * On open, focus lands on the first form field in the body (`[data-autofocus]` wins) so
 * the user can type immediately; with no field it falls back to Radix's default.
 */
import * as React from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useBeforeUnload, useNavigationGuard } from '@/lib/use-unsaved-changes';
import { overlayClass } from './dialog';
import { DrawerFormContext, type DrawerForm } from './drawer-cancel';
import { UnsavedChangesDialog } from './unsaved-changes';
import { useDialogFocus } from './use-dialog-focus';

export { useDrawerClose } from './drawer-cancel';

export type DrawerWidth = 35 | 45 | 60;

const WIDTH_CLASS: Readonly<Record<DrawerWidth, string>> = {
  35: 'w-full sm:w-[35vw] sm:min-w-[440px]',
  45: 'w-full sm:w-[45vw] sm:min-w-[520px]',
  60: 'w-full sm:w-[60vw] sm:min-w-[640px]',
};

export interface DrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode;
  /** Extra header content (e.g. wizard pills) under the title. */
  readonly headerExtra?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly width?: DrawerWidth;
  /** Guard closing while there are unsaved changes. */
  readonly dirty?: boolean;
  readonly children: React.ReactNode;
  readonly className?: string;
  readonly bodyClassName?: string;
}

const AUTOFOCUS_SELECTOR = '[data-autofocus]';
const FIELD_SELECTOR = [
  'input:not([type=hidden]):not([disabled]):not([readonly])',
  'select:not([disabled])',
  'textarea:not([disabled]):not([readonly])',
  '[role=combobox]:not([disabled])',
].join(',');

/** First field a user would type into, or null. Exported for tests. */
export function firstFormField(root: ParentNode | null): HTMLElement | null {
  if (!root) return null;
  return (
    root.querySelector<HTMLElement>(AUTOFOCUS_SELECTOR) ?? root.querySelector<HTMLElement>(FIELD_SELECTOR)
  );
}

/**
 * A control whose popup is open: an expanded combobox or popup button (not a plain disclosure),
 * or a non-Radix popup root that marks itself with `data-popup-open` (ui/dropdown).
 */
const OPEN_POPUP_OWNER =
  '[role="combobox"][aria-expanded="true"], [aria-haspopup][aria-expanded="true"], [data-popup-open]';

/**
 * Does this Escape belong to something inside the drawer rather than to the drawer (F-95)?
 * Radix popovers, selects and date pickers are their own layers and already take Escape first.
 * This covers the rest: an IME composition being cancelled, and any control that reports an open
 * popup (an expanded combobox or aria-haspopup button, e.g. a non-Radix dropdown). Their Escape
 * closes that popup only; it never closes the drawer or opens the unsaved changes prompt.
 * Exported for tests.
 */
export function escapeBelongsToInnerControl(event: Pick<KeyboardEvent, 'target' | 'isComposing'>): boolean {
  if (event.isComposing) return true;
  const target = event.target;
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return target.closest(OPEN_POPUP_OWNER) !== null;
}

export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  headerExtra,
  footer,
  width = 45,
  dirty: dirtyProp = false,
  children,
  className,
  bodyClassName,
}: DrawerProps) {
  const [confirmClose, setConfirmClose] = React.useState(false);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  // Forms inside that have unsaved changes, by their own report.
  const [forms, setForms] = React.useState<ReadonlySet<string>>(new Set());
  const report = React.useCallback((form: string, formDirty: boolean) => {
    setForms((prev) => {
      if (prev.has(form) === formDirty) return prev;
      const next = new Set(prev);
      if (formDirty) next.add(form);
      else next.delete(form);
      return next;
    });
  }, []);
  const dirty = dirtyProp || forms.size > 0;
  const guarded = open && dirty;
  useBeforeUnload(guarded);
  const nav = useNavigationGuard(guarded);
  const { probe, ...focus } = useDialogFocus({
    onOpenAutoFocus: (event) => {
      const field = firstFormField(bodyRef.current);
      event.preventDefault();
      // No form field: focus the panel itself, so a mouse-opened drawer shows no focus box on the ×.
      if (field) field.focus();
      else (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
    },
  });

  const requestOpenChange = (next: boolean) => {
    if (!next && dirty) {
      setConfirmClose(true);
      return;
    }
    onOpenChange(next);
  };

  const leave = () => {
    if (nav.pendingHref) {
      onOpenChange(false);
      nav.proceed();
    } else {
      setConfirmClose(false);
      onOpenChange(false);
    }
  };

  const stay = () => {
    setConfirmClose(false);
    nav.cancel();
  };

  const form: DrawerForm = { dirty, close: () => requestOpenChange(false), report };

  return (
    <DrawerFormContext.Provider value={form}>
      <DialogPrimitive.Root open={open} onOpenChange={requestOpenChange}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className={overlayClass} />
          <DialogPrimitive.Content
            className={cn(
              'fixed inset-y-0 right-0 z-50 flex max-w-full flex-col border-l border-border bg-surface shadow-lg outline-none',
              'transition-transform duration-200 ease-out data-[state=closed]:translate-x-full',
              WIDTH_CLASS[width],
              className,
            )}
            {...(description ? {} : { 'aria-describedby': undefined })}
            onEscapeKeyDown={(event) => {
              if (escapeBelongsToInnerControl(event)) event.preventDefault();
            }}
            {...focus}
          >
            {probe}
            <div className="flex shrink-0 items-start gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="text-md font-semibold leading-6 text-foreground">
                  {title}
                </DialogPrimitive.Title>
                {description ? (
                  <DialogPrimitive.Description className="mt-0.5 text-xs leading-4 text-secondary">
                    {description}
                  </DialogPrimitive.Description>
                ) : null}
                {headerExtra ? <div className="mt-3">{headerExtra}</div> : null}
              </div>
              <DialogPrimitive.Close
                aria-label="Close"
                className="-mr-1 rounded-md p-1.5 text-faint transition-colors hover:bg-neutral-soft hover:text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/30"
              >
                <X className="h-4 w-4" aria-hidden />
              </DialogPrimitive.Close>
            </div>
            {/* A sticky footer inside the body (wizard footer, SubmitBar sticky) sits flush: no bottom padding shows under it. */}
            <div
              ref={bodyRef}
              className={cn(
                'min-h-0 flex-1 overflow-y-auto px-5 py-4 ks-scroll has-[[data-sticky-footer]]:pb-0',
                bodyClassName,
              )}
            >
              {children}
            </div>
            {footer ? (
              <div className="sticky bottom-0 flex shrink-0 items-center justify-end gap-2 border-t border-border bg-surface px-5 py-3 shadow-[0_-1px_2px_rgba(16,24,40,0.04)]">
                {footer}
              </div>
            ) : null}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <UnsavedChangesDialog open={confirmClose || nav.pendingHref !== null} onStay={stay} onLeave={leave} />
    </DrawerFormContext.Provider>
  );
}
