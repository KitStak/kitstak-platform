'use server';
import { z } from 'zod';
import {
  deleteOneTimeCharge,
  deleteVersion,
  requestReview,
  sendBack,
  unpublishVersion,
} from '@/server/domain/programs';
import {
  createSchema,
  updateSchema,
  publishSchema,
  chargeSchema,
  chargeUpdateSchema,
  createDraftVersionOperation,
  updateDraftVersionOperation,
  publishVersionOperation,
  addOneTimeChargeOperation,
  updateOneTimeChargeOperation,
} from '@/server/operations/price-cards';
import { runAction } from './_action';
import { uuid } from './program-schemas';

export async function createDraftVersionAction(input: z.input<typeof createSchema>) {
  return runAction(createDraftVersionOperation.schema, input, createDraftVersionOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function updateDraftVersionAction(input: z.input<typeof updateSchema>) {
  return runAction(updateDraftVersionOperation.schema, input, updateDraftVersionOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function publishVersionAction(input: z.input<typeof publishSchema>) {
  return runAction(publishVersionOperation.schema, input, publishVersionOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

const versionOnly = z.object({ versionId: uuid });
export async function unpublishVersionAction(input: z.input<typeof versionOnly>) {
  return runAction(
    versionOnly,
    input,
    async (data, ctx) => {
      await unpublishVersion(ctx, data.versionId);
      return {};
    },
    { permission: 'core.org.read', revalidate: false },
  );
}
export async function deleteVersionAction(input: z.input<typeof versionOnly>) {
  return runAction(
    versionOnly,
    input,
    async (data, ctx) => {
      await deleteVersion(ctx, data.versionId);
      return {};
    },
    { permission: 'core.org.read', revalidate: false },
  );
}
export async function requestReviewAction(input: z.input<typeof versionOnly>) {
  return runAction(
    versionOnly,
    input,
    async (data, ctx) => {
      await requestReview(ctx, data.versionId);
      return {};
    },
    { permission: 'core.org.read', revalidate: false },
  );
}

const sendBackSchema = z.object({
  versionId: uuid,
  note: z.string().trim().min(1, 'Add a note that says what to change.').max(2000),
});
export async function sendBackAction(input: z.input<typeof sendBackSchema>) {
  return runAction(
    sendBackSchema,
    input,
    async (data, ctx) => {
      await sendBack(ctx, data.versionId, data.note);
      return {};
    },
    { permission: 'core.org.read', revalidate: false },
  );
}

export async function addOneTimeChargeAction(input: z.input<typeof chargeSchema>) {
  return runAction(addOneTimeChargeOperation.schema, input, addOneTimeChargeOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function updateOneTimeChargeAction(input: z.input<typeof chargeUpdateSchema>) {
  return runAction(updateOneTimeChargeOperation.schema, input, updateOneTimeChargeOperation.run, {
    permission: 'core.org.read',
    revalidate: false,
  });
}

export async function deleteOneTimeChargeAction(input: { id: string }) {
  return runAction(
    z.object({ id: uuid }),
    input,
    async (data, ctx) => {
      await deleteOneTimeCharge(ctx, data.id);
      return {};
    },
    { permission: 'core.org.read', revalidate: false },
  );
}
