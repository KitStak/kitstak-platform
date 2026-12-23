import { sql, type SQL } from 'drizzle-orm';
import { authorizeDirectory, type DirectoryActor } from './shared-directory';
import { queryRows, type Executor } from './programs/executor';

/** The most parked rows an app shows. Portal lists them all. */
export const PARKED_LIMIT = 50;

/** Only provider bridges supply these static fragments. Never construct them from form data. */
export function inboxRecovery(
  consumer: 'projects' | 'pulse' | 'ledger',
  table: SQL,
  eligible: SQL,
  reset: SQL,
  /** What marks a row done in this inbox, so a dismissed row is never taken or listed again. */
  close: SQL,
  blocked: SQL = sql`false`,
) {
  return {
    consumer,
    list(db: Executor, actor: DirectoryActor) {
      return db.transaction(async (tx) => {
        await authorizeDirectory(tx, actor);
        // xmin identifies the observed tuple version, including a crashed fifth attempt
        // without a failure timestamp. A later attempt changes the version.
        return queryRows<{
          id: string;
          kind: string;
          attempts: number;
          generation: string;
          created: string;
          blocked: boolean;
        }>(
          tx,
          sql`
          select id,kind,attempts,xmin::text generation,created_at::text created, ${blocked} blocked from ${table} parked
          where org_id=${actor.orgId} and (${eligible}) order by created_at,id`,
        );
      });
    },
    /** The same rows for the inbox's own app to show. That app checks the person and scopes the read. */
    parked(db: Pick<Executor, 'execute'>, orgId: string) {
      return queryRows<{ id: string; kind: string; attempts: number; since: string }>(
        db,
        sql`select id::text id,kind,attempts,created_at::text since from ${table} parked
          where org_id=${orgId}::uuid and (${eligible}) order by created_at,id limit ${PARKED_LIMIT + 1}`,
      );
    },
    retry(db: Executor, actor: DirectoryActor, id: string, generation: string) {
      return db.transaction(async (tx) => {
        await authorizeDirectory(tx, actor);
        const audit = await queryRows(
          tx,
          sql`
        with failed as (
          select id,org_id,attempts from ${table} parked
          where org_id=${actor.orgId} and id=${id}::uuid and xmin::text=${generation}
          and (${eligible}) and not (${blocked}) for update
        ), reset as (
          update ${table} e set attempts=0,${reset} from failed f
          where e.id=f.id and e.org_id=f.org_id returning f.id,f.org_id,f.attempts
        )
        insert into core.event_recoveries(org_id,event_id,consumer,actor_id,attempts,reason)
        select org_id,id,${consumer},${actor.userId},attempts,'legacy_handler_failed' from reset returning id`,
        );
        return audit.length === 1;
      });
    },
    /** Closes one observed failure without running it. A row a newer delivery replaced may go too. */
    dismiss(db: Executor, actor: DirectoryActor, id: string, generation: string) {
      return db.transaction(async (tx) => {
        await authorizeDirectory(tx, actor);
        const audit = await queryRows(
          tx,
          sql`
        with failed as (
          select id,org_id,attempts from ${table} parked
          where org_id=${actor.orgId} and id=${id}::uuid and xmin::text=${generation}
          and (${eligible}) for update
        ), closed as (
          update ${table} e set ${close} from failed f
          where e.id=f.id and e.org_id=f.org_id returning f.id,f.org_id,f.attempts
        )
        insert into core.event_recoveries(org_id,event_id,consumer,actor_id,attempts,reason)
        select org_id,id,${consumer},${actor.userId},attempts,'dismissed:legacy_handler_failed' from closed returning id`,
        );
        return audit.length === 1;
      });
    },
  };
}
