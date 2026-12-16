'use server';
/** Settings actions (SPEC 6, 11): General, and loading or clearing the sample data. */
import { z } from 'zod';
import { removeLogo, saveGeneralSettings } from '@/server/domain/general-settings';
import { clearSample, loadSample, type SampleState } from '@/server/domain/sample';
import { runAction, type ActionResult } from './_action';

const addressSchema = z.object({
  line1: z.string().max(200).optional(),
  city: z.string().max(100).optional(),
  region: z.string().max(100).optional(),
  postalCode: z.string().max(20).optional(),
  country: z.string().max(100).optional(),
});

const generalSchema = z.object({
  companyName: z.string().max(200).nullable(),
  address: addressSchema.nullable(),
  remitText: z.string().max(2000, 'Keep payment instructions under 2000 letters.').nullable(),
  timezone: z.string().min(1, 'Pick a time zone.').max(64),
  workingDays: z.array(z.number().int().min(0).max(6)).max(7),
  pdfFooterEnabled: z.boolean(),
  version: z.number().int().min(0),
});

export async function saveGeneralSettingsAction(
  input: z.input<typeof generalSchema>,
): Promise<ActionResult<null>> {
  return runAction(
    generalSchema,
    input,
    async ({ version, ...rest }, ctx) => {
      await saveGeneralSettings(ctx, rest, version);
      return null;
    },
    { permission: 'settings:manage' },
  );
}

export async function loadSampleAction(): Promise<ActionResult<SampleState>> {
  return runAction(z.object({}), {}, (_data, ctx) => loadSample(ctx), { permission: 'settings:manage' });
}

export async function clearSampleAction(): Promise<ActionResult<{ readonly removed: number }>> {
  return runAction(z.object({}), {}, (_data, ctx) => clearSample(ctx), { permission: 'settings:manage' });
}

export async function removeLogoAction(): Promise<ActionResult<null>> {
  return runAction(
    z.object({}),
    {},
    async (_data, ctx) => {
      await removeLogo(ctx);
      return null;
    },
    { permission: 'settings:manage' },
  );
}
