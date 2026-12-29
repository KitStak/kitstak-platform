'use client';
/**
 * `Command.Dialog` of cmdk with the focus rule of our dialogs. A palette opens with a shortcut, so
 * Radix knows no trigger, and on close keyboard focus fell to the top of the page.
 */
import type { ComponentPropsWithoutRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import { useReturnFocus } from './return-focus';

export function CommandDialog({
  open,
  onOpenChange,
  label,
  overlayClassName,
  contentClassName,
  ...command
}: Omit<ComponentPropsWithoutRef<typeof Command.Dialog>, 'container' | 'modal' | 'defaultOpen'>) {
  const { probe, ...focus } = useReturnFocus();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay cmdk-overlay="" className={overlayClassName} />
        <Dialog.Content cmdk-dialog="" aria-describedby={undefined} className={contentClassName} {...focus}>
          {probe}
          <Dialog.Title className="sr-only">{label}</Dialog.Title>
          <Command label={label} {...command} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
