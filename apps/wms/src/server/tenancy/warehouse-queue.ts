import { runAsActor } from '@kitstak/db/request-actor';
import { sql } from 'drizzle-orm';
import type { AppDb } from '@/server/api/db';
import { AppError } from '@/server/api/errors';
import { dbGet } from '@/server/db/sql';
import type { ProvisionInput } from './provision';

export function submitSetup(db: AppDb, input: ProvisionInput) {
  return runAsActor(input.userId, async () => {
    const job = await dbGet<{ id: string }>(
      db,
      sql`INSERT INTO wms_setup.jobs(org_id,warehouse)
 VALUES (${input.orgId}::uuid,${JSON.stringify(input.warehouse)}::jsonb)
 ON CONFLICT DO NOTHING RETURNING id`,
    ).catch(() => {
      // The database error may include contact details from the bound JSON.
      throw new AppError('BUSY', 'Could not accept warehouse setup. Check your access or try later.');
    });
    if (!job)
      throw new AppError(
        'BUSY',
        'Warehouse setup is already pending. Check the warehouse switcher before retrying.',
      );
    return job.id;
  });
}
export function setupStatus(db: AppDb, userId: string, orgId: string, id: string) {
  return runAsActor(userId, () =>
    dbGet<{ state: string; warehouse_code: string | null }>(
      db,
      sql`SELECT state,warehouse_code FROM wms_setup.jobs WHERE id=${id}::uuid AND org_id=${orgId}::uuid`,
    ),
  );
}

/** Keep the existing synchronous route contract. Set the organization only on confirmed success. */
export async function dispatchSetup(db: AppDb, input: ProvisionInput) {
  const id = await submitSetup(db, input);
  const end = Date.now() + 120000;
  do {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const row = await setupStatus(db, input.userId, input.orgId, id);
    if (row?.state === 'done' && row.warehouse_code) return { warehouseCode: row.warehouse_code };
    if (!row || !['queued', 'running'].includes(row.state))
      throw new AppError(
        'INVALID_STATE',
        'Warehouse setup did not complete. Review your membership and plan before retrying.',
      );
  } while (Date.now() < end);
  throw new AppError(
    'BUSY',
    'Warehouse setup is still pending. Check the warehouse switcher before retrying.',
  );
}
