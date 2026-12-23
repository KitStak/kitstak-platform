'use client';

/**
 * Focus for every WMS dialog, drawer and confirm question (UX-01): it goes back to the control that
 * opened it, by the rule all KitStak apps share. The opener's tooltip stays closed.
 */
import { useReturnFocus } from '@kitstak/ui/primitives/return-focus';
import { suppressNextTooltipFocus } from './tooltip';

type Handlers = Omit<NonNullable<Parameters<typeof useReturnFocus>[0]>, 'onReturn'>;

export function useDialogFocus(handlers: Handlers = {}) {
  return useReturnFocus({ ...handlers, onReturn: suppressNextTooltipFocus });
}
