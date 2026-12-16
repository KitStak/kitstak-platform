'use server';
/** Time clock, phone clock and labor rule actions (docs/crew/SPEC.md 6.1 `/settings/kiosks`, `/settings/rules`, `/clock`). */
import type { z } from 'zod';
import {
  createDeviceOperation,
  phoneClockSettingsOperation,
  phonePunchOperation,
  previewRulesOperation,
  removeDeviceOperation,
  replaceDeviceLinkOperation,
  revokeDeviceOperation,
  saveRulesOperation,
  siteFenceOperation,
  updateDeviceOperation,
} from '@/server/operations/clock';
import { runAction } from './_action';

export async function createDeviceAction(input: z.input<typeof createDeviceOperation.schema>) {
  return runAction(createDeviceOperation.schema, input, createDeviceOperation.run, {
    permission: 'kiosk:manage',
  });
}
export async function updateDeviceAction(input: z.input<typeof updateDeviceOperation.schema>) {
  return runAction(updateDeviceOperation.schema, input, updateDeviceOperation.run, {
    permission: 'kiosk:manage',
  });
}
export async function revokeDeviceAction(input: z.input<typeof revokeDeviceOperation.schema>) {
  return runAction(revokeDeviceOperation.schema, input, revokeDeviceOperation.run, {
    permission: 'kiosk:manage',
  });
}
export async function replaceDeviceLinkAction(input: z.input<typeof replaceDeviceLinkOperation.schema>) {
  return runAction(replaceDeviceLinkOperation.schema, input, replaceDeviceLinkOperation.run, {
    permission: 'kiosk:manage',
  });
}
export async function removeDeviceAction(input: z.input<typeof removeDeviceOperation.schema>) {
  return runAction(removeDeviceOperation.schema, input, removeDeviceOperation.run, {
    permission: 'kiosk:manage',
  });
}
export async function savePhoneClockSettingsAction(
  input: z.input<typeof phoneClockSettingsOperation.schema>,
) {
  return runAction(phoneClockSettingsOperation.schema, input, phoneClockSettingsOperation.run, {
    permission: 'kiosk:manage',
  });
}
export async function saveSiteFenceAction(input: z.input<typeof siteFenceOperation.schema>) {
  return runAction(siteFenceOperation.schema, input, siteFenceOperation.run, { permission: 'kiosk:manage' });
}
export async function saveRulesAction(input: z.input<typeof saveRulesOperation.schema>) {
  return runAction(saveRulesOperation.schema, input, saveRulesOperation.run, { permission: 'rules:manage' });
}
/** Writes nothing: works in view only too. */
export async function previewRulesAction(input: z.input<typeof previewRulesOperation.schema>) {
  return runAction(previewRulesOperation.schema, input, previewRulesOperation.run, {
    permission: 'punch:edit',
    read: true,
    revalidate: false,
  });
}
export async function phonePunchAction(input: z.input<typeof phonePunchOperation.schema>) {
  return runAction(phonePunchOperation.schema, input, phonePunchOperation.run, { permission: 'self:clock' });
}
