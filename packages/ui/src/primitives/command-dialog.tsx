'use client';

import type { ComponentPropsWithoutRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Command } from 'cmdk';
import { useReturnFocus } from './dialog';

/** Palettes also open via a keyboard shortcut, without a Radix trigger. */
export function CommandDialog({
  open,
  onOpenChange,
  label,
  overlayClassName,
  contentClassName,
  container,
  modal,
  defaultOpen,
  ...command
}: ComponentPropsWithoutRef<typeof Command.Dialog>) {
  const { probe, ...focus } = useReturnFocus();
  return (
    <Dialog.Root open={open} defaultOpen={defaultOpen} modal={modal} onOpenChange={onOpenChange}>
      <Dialog.Portal container={container}>
        <Dialog.Overlay cmdk-overlay="" className={overlayClassName} />
        <Dialog.Content cmdk-dialog="" className={contentClassName} aria-describedby={undefined} {...focus}>
          {probe}
          <Dialog.Title className="sr-only">{label ?? 'Commands'}</Dialog.Title>
          <Command label={label} {...command} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
