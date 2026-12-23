/**
 * `pnpm -F kitstak-crew db:seed --reset-clock`: before Phases 3 and 4 run, takes away the org's clock
 * story (punches, fixes, time cards, attendance events and the rollover mark, approvals, payroll files) under `crew.allow_purge`, so the seed makes
 * it again from scratch with today's dates. Local dev only: the seed refuses to run in production.
 * The browser checks (apps/crew/e2e, flow 7) use it to put the waiting MLT1 week back after they approve it.
 */
import 'server-only';
import { getPool } from '@/server/db';

export interface ResetClockSummary {
  readonly punches: number;
  readonly approvals: number;
  readonly exports: number;
}

export async function resetClock(orgId: string): Promise<ResetClockSummary> {
  if (process.env.NODE_ENV === 'production') throw new Error('The Crew seed never runs in production.');
  const client = await getPool().connect();
  try {
    await client.query('begin');
    await client.query(`set local crew.allow_purge = 'on'`);
    await client.query(
      'update crew.punches set superseded_by_edit_id = null where org_id = $1 and superseded_by_edit_id is not null',
      [orgId],
    );
    await client.query('delete from crew.punch_edits where org_id = $1', [orgId]);
    await client.query('delete from crew.time_segments where org_id = $1', [orgId]);
    await client.query('delete from crew.time_days where org_id = $1', [orgId]);
    // Attendance is found from the punches: it goes with them, and the next rollover finds it again.
    if ((await client.query("select to_regclass('crew.attendance_events') is not null as ok")).rows[0]?.ok) {
      await client.query('delete from crew.attendance_events where org_id = $1', [orgId]);
      await client.query('update crew.sites set last_rollover_date = null where org_id = $1', [orgId]);
    }
    const punches = await client.query('delete from crew.punches where org_id = $1', [orgId]);
    const approvals = await client.query('delete from crew.week_approvals where org_id = $1', [orgId]);
    const files = await client.query<{ file_attachment_id: string | null }>(
      'delete from crew.payroll_exports where org_id = $1 returning file_attachment_id',
      [orgId],
    );
    const fileIds = files.rows.map((row) => row.file_attachment_id).filter((id): id is string => Boolean(id));
    if (fileIds.length > 0)
      await client.query(
        `delete from core.document_files where org_id = $1 and app = 'crew' and purpose = 'payroll_export' and id = any($2::uuid[])`,
        [orgId, fileIds],
      );
    await client.query('commit');
    return {
      punches: punches.rowCount ?? 0,
      approvals: approvals.rowCount ?? 0,
      exports: files.rowCount ?? 0,
    };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}
