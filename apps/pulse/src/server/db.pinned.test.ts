/**
 * Pins what the Pulse database guard in `src/server/db.ts` sends to Postgres and says when it refuses,
 * word for word, so a move of the guard (T-13) or a later edit cannot change the probe, the
 * opening statement, how long an answer is kept or a message without a failing test.
 * `db-guard.db.test.ts` proves the guard against a real database; this file needs none.
 */
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkGuardRole, createGuardedDb, dbGuardInForce, refreshGuardRole } from '@/server/db';
import { DbGuardError, dbGuardRefusals, withOrg } from '@/server/db/scope';

const APP = 'pulse';
const LABEL = 'Pulse';
const ROLE = 'pulse_app';
const PROBE_TABLE = 'pulse.jobs';
const GRANTS_FILE = 'drizzle/0009_db_guard_role.sql';
const GUARD_FLAG = 'PULSE_DB_GUARD';
const MISSING_ROLE_HINT = 'Run the Pulse migrations, or make it by hand (CONTRACTS section 12, rule 13).';
const WRITES_PROBE = `select has_table_privilege('pulse.jobs', 'INSERT')
            and has_table_privilege('pulse.jobs', 'UPDATE')
            and has_table_privilege('pulse.jobs', 'DELETE') as ok,
            row_security_active('pulse.jobs') and not exists (
              select from pg_class c join pg_namespace n on n.oid=c.relnamespace
              join pg_attribute a on a.attrelid=c.oid and a.attname='org_id' and not a.attisdropped
              where n.nspname='pulse' and c.relkind in ('r','p') and not row_security_active(c.oid)
            ) as protected`;

const ORG = '11111111-1111-4111-8111-111111111111';
const NO_ORG = '00000000-0000-0000-0000-000000000000';
const SETUP = `SET LOCAL ROLE "${ROLE}"; SELECT set_config('${APP}.org_id', '${ORG}', true), set_config('core.org_id', '${ORG}', true)`;
const REFUSAL = `${LABEL} cannot verify the workspace database role.`;

type Answer = unknown[] | Error;
const result = (rows: unknown[]) => ({ rows, rowCount: rows.length, fields: [], command: 'SELECT', oid: 0 });
const denied = (message = 'permission denied'): Error => Object.assign(new Error(message), { code: '42501' });
const textOf = (query: string | { text: string }): string => (typeof query === 'string' ? query : query.text);

/** What a database with a working plain role answers to the probe. */
function healthy(text: string): Answer {
  if (/from pg_roles r/.test(text)) return [{ login: 'app_login', step_out: true }];
  if (/select rolsuper, rolbypassrls/.test(text)) return [{ rolsuper: false, rolbypassrls: false }];
  if (/has_table_privilege/.test(text)) return [{ ok: true, protected: true }];
  return [];
}

/** A pool that records every statement and answers from `answer` (the healthy database when it returns undefined). */
function pool(answer: (text: string) => Answer | undefined = () => undefined) {
  const sent: string[] = [];
  const released: unknown[] = [];
  const query = async (config: string | { text: string }) => {
    const text = textOf(config);
    sent.push(text);
    const found = answer(text) ?? healthy(text);
    if (found instanceof Error) throw found;
    return result(found);
  };
  const client = { query, release: (error?: unknown) => void released.push(error) };
  const connect = vi.fn(async () => client);
  return { pool: { connect, query } as unknown as pg.Pool, sent, released, connect };
}

const probeSent = (sent: string[]): number => sent.filter((text) => /from pg_roles r/.test(text)).length;

describe(`the ${LABEL} database guard, pinned`, () => {
  let logged: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // The check reads `env.DATABASE_URL`, so the environment has to parse. Test values only.
    vi.stubEnv('DATABASE_URL', 'postgres://app_login:secret@127.0.0.1:5432/kitstak');
    vi.stubEnv('BETTER_AUTH_SECRET', 'pinned-test-secret-not-used-anywhere-real');
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000');
    logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('the role check', () => {
    it('sends this probe, in this order, and rolls it back', async () => {
      const { pool: app, sent, released } = pool();
      await expect(checkGuardRole(app)).resolves.toEqual({
        ready: true,
        definite: true,
        reason: null,
        login: 'app_login',
        loginCanStepOut: true,
      });
      expect(sent).toEqual([
        `select current_user::text as login,
              (r.rolsuper or r.rolbypassrls or exists (
                 select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = '${APP}' and c.relkind in ('r', 'p') and pg_has_role(current_user, c.relowner, 'USAGE'))) as step_out
         from pg_roles r where r.rolname = current_user`,
        'select rolsuper, rolbypassrls from pg_roles where rolname = $1',
        'BEGIN',
        `SET LOCAL ROLE "${ROLE}"`,
        `SELECT set_config('${APP}.org_id', '${NO_ORG}', true)`,
        `select 1 from ${PROBE_TABLE} limit 0`,
        'select 1 from core.member limit 0',
        WRITES_PROBE,
        'ROLLBACK',
      ]);
      expect(released).toEqual([undefined]);
    });

    it('refuses a role name that is not a plain identifier without a query', async () => {
      const { pool: app, connect } = pool();
      await expect(checkGuardRole(app, 'x"; drop')).resolves.toEqual({
        ready: false,
        definite: true,
        reason: 'The role name is not valid.',
        login: null,
        loginCanStepOut: null,
      });
      expect(connect).not.toHaveBeenCalled();
    });

    it('is unsure when the database does not answer', async () => {
      const app = { connect: async () => Promise.reject(new Error('no route')) } as unknown as pg.Pool;
      await expect(checkGuardRole(app)).resolves.toEqual({
        ready: false,
        definite: false,
        reason: 'The database did not answer (no route).',
        login: null,
        loginCanStepOut: null,
      });
    });

    it('is unsure when the check breaks part way', async () => {
      const { pool: app } = pool((text) =>
        /core\.member/.test(text) ? new Error('connection lost') : undefined,
      );
      await expect(checkGuardRole(app)).resolves.toEqual({
        ready: false,
        definite: false,
        reason: 'The check could not finish (connection lost).',
        login: 'app_login',
        loginCanStepOut: true,
      });
    });

    it('says why, in these words, for each definite failure', async () => {
      const cases: Array<[(text: string) => Answer | undefined, string]> = [
        [
          (text) => (/select rolsuper, rolbypassrls/.test(text) ? [] : undefined),
          `The role ${ROLE} is not in the database. ${MISSING_ROLE_HINT}`,
        ],
        [
          (text) =>
            /select rolsuper, rolbypassrls/.test(text)
              ? [{ rolsuper: false, rolbypassrls: true }]
              : undefined,
          `The role ${ROLE} can skip row level security, so it would not keep workspaces apart. Run: ALTER ROLE ${ROLE} NOSUPERUSER NOBYPASSRLS;`,
        ],
        [
          (text) => (/^SET LOCAL ROLE/.test(text) ? denied() : undefined),
          `The login app_login may not switch to ${ROLE}. Run as a database admin: GRANT ${ROLE} TO app_login WITH SET TRUE; (on PostgreSQL 15 and older: GRANT ${ROLE} TO app_login;)`,
        ],
        [
          (text) => (text === `select 1 from ${PROBE_TABLE} limit 0` ? denied() : undefined),
          `The role ${ROLE} has no read grant on the ${APP} tables or on core.member. Apply ${GRANTS_FILE} again as the owner of the tables.`,
        ],
        [
          (text) => (/has_table_privilege/.test(text) ? [{ ok: false, protected: true }] : undefined),
          `The role ${ROLE} cannot add, change or remove rows in the ${APP} tables. Apply ${GRANTS_FILE} again as the owner of the tables.`,
        ],
        [
          (text) => (/has_table_privilege/.test(text) ? [{ ok: true, protected: false }] : undefined),
          `Row security is inactive on a ${LABEL} workspace table for ${ROLE}.`,
        ],
      ];
      for (const [answer, reason] of cases) {
        const { pool: app } = pool(answer);
        await expect(checkGuardRole(app)).resolves.toEqual({
          ready: false,
          definite: true,
          reason,
          login: 'app_login',
          loginCanStepOut: true,
        });
      }
    });

    it('is unsure when the rollback fails, and hands the broken connection back as broken', async () => {
      const { pool: app, released } = pool((text) => (text === 'ROLLBACK' ? new Error('gone') : undefined));
      await expect(checkGuardRole(app)).resolves.toEqual({
        ready: false,
        definite: false,
        reason: 'The check could not finish (gone).',
        login: 'app_login',
        loginCanStepOut: true,
      });
      expect(released).toEqual([expect.objectContaining({ message: 'gone' })]);
    });
  });

  describe('a guarded statement', () => {
    beforeEach(() => {
      vi.stubEnv(GUARD_FLAG, '1');
      vi.stubEnv('NODE_ENV', 'development');
    });

    it('opens with the plain role and the workspace, on the app pool', async () => {
      const { pool: app, sent } = pool();
      const owner = pool();
      const db = createGuardedDb(app, () => owner.pool);
      await withOrg(ORG, () => db.execute(sql`select 42`));
      expect(sent.slice(-3)).toEqual([`BEGIN; ${SETUP}`, 'select 42', 'COMMIT']);
      expect(owner.sent).toEqual([]);
    });

    it('opens a transaction with begin, then the plain role and the workspace', async () => {
      const { pool: app, sent } = pool();
      const db = createGuardedDb(app);
      await withOrg(ORG, () => db.transaction(async (tx) => tx.execute(sql`select 42`)));
      const from = sent.indexOf('begin');
      expect(sent.slice(from)).toEqual(['begin', SETUP, 'select 42', 'commit']);
    });

    it('rolls back and frees the connection when the statement fails', async () => {
      const {
        pool: app,
        sent,
        released,
      } = pool((text) => (text === 'select 42' ? new Error('bad') : undefined));
      const db = createGuardedDb(app);
      await expect(withOrg(ORG, () => db.execute(sql`select 42`))).rejects.toThrow();
      expect(sent.at(-1)).toBe('ROLLBACK');
      expect(released.at(-1)).toBeUndefined();
    });

    it('refuses a statement with no scope', async () => {
      const { pool: app } = pool();
      const db = createGuardedDb(app);
      await expect(db.execute(sql`select 42`)).rejects.toMatchObject({ cause: expect.any(DbGuardError) });
      // The test setup fails a file that leaves a refusal behind: this one is the point of the test.
      expect(dbGuardRefusals(true)).toHaveLength(1);
    });

    it('keeps a ready answer for 30 seconds, then checks again', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { pool: app, sent } = pool();
      const db = createGuardedDb(app);
      await withOrg(ORG, () => db.execute(sql`select 1`));
      vi.setSystemTime(Date.now() + 29_000);
      await withOrg(ORG, () => db.execute(sql`select 2`));
      expect(probeSent(sent)).toBe(1);
      vi.setSystemTime(Date.now() + 2_000);
      await withOrg(ORG, () => db.execute(sql`select 3`));
      expect(probeSent(sent)).toBe(2);
      expect(dbGuardInForce(app)).toMatchObject({ requested: true, active: true });
    });

    it('checks again after a statement is refused the role itself', async () => {
      let refuse = false;
      const { pool: app, sent } = pool((text) =>
        refuse && /^BEGIN; SET LOCAL ROLE/.test(text)
          ? denied('permission denied to set role "x"')
          : undefined,
      );
      const db = createGuardedDb(app);
      await withOrg(ORG, () => db.execute(sql`select 1`));
      refuse = true;
      await expect(withOrg(ORG, () => db.execute(sql`select 2`))).rejects.toThrow();
      refuse = false;
      await withOrg(ORG, () => db.execute(sql`select 3`));
      expect(probeSent(sent)).toBe(2);
      // A permission refusal is noted for the test setup too. Expected here.
      expect(dbGuardRefusals(true)).toHaveLength(1);
    });

    it('keeps a failed answer for 30 seconds, and runs as the login role meanwhile outside production', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { pool: app, sent } = pool((text) => (/^SET LOCAL ROLE/.test(text) ? denied() : undefined));
      const owner = pool();
      const db = createGuardedDb(app, () => owner.pool);
      await withOrg(ORG, () => db.execute(sql`select 1`));
      vi.setSystemTime(Date.now() + 29_000);
      await withOrg(ORG, () => db.execute(sql`select 2`));
      expect(probeSent(sent)).toBe(1);
      expect(owner.sent).toEqual(['select 1', 'select 2']);
      vi.setSystemTime(Date.now() + 2_000);
      await withOrg(ORG, () => db.execute(sql`select 3`));
      expect(probeSent(sent)).toBe(2);
      expect(dbGuardInForce(app)).toMatchObject({ requested: true, active: false });
    });

    it('does not keep an unsure answer, says so, and goes ahead guarded outside production', async () => {
      let lost = true;
      const { pool: app, sent } = pool((text) =>
        lost && /from pg_roles r/.test(text) ? new Error('connection lost') : undefined,
      );
      const owner = pool();
      const db = createGuardedDb(app, () => owner.pool);
      await withOrg(ORG, () => db.execute(sql`select 1`));
      expect(sent.slice(-3)[0]).toMatch(/^BEGIN; SET LOCAL ROLE/);
      expect(owner.sent).toEqual([]);
      expect(dbGuardInForce(app).check).toBeNull();
      lost = false;
      await withOrg(ORG, () => db.execute(sql`select 2`));
      expect(probeSent(sent)).toBe(2);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith(
        `[${APP}] THE DATABASE GUARD IS NOT IN FORCE. The check could not finish (connection lost). ` +
          'Local owner fallback is enabled. ' +
          `${LABEL} checks again every 30 seconds. GET /api/health with the health token shows the reason.`,
      );
    });

    it('refuses an unsure answer in production, and checks again on the next statement', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      let lost = true;
      const { pool: app, sent } = pool((text) =>
        lost && /from pg_roles r/.test(text) ? new Error('connection lost') : undefined,
      );
      const owner = pool();
      const db = createGuardedDb(app, () => owner.pool);
      const refused = await withOrg(ORG, () => db.execute(sql`select 1`)).catch((error: unknown) => error);
      expect((refused as { cause: Error }).cause).toBeInstanceOf(DbGuardError);
      expect((refused as { cause: Error }).cause.message).toBe(REFUSAL);
      expect(sent.some((text) => /^BEGIN; SET LOCAL ROLE/.test(text))).toBe(false);
      expect(owner.sent).toEqual([]);
      lost = false;
      await withOrg(ORG, () => db.execute(sql`select 2`));
      expect(probeSent(sent)).toBe(2);
    });

    it('shares one probe between statements that start together', async () => {
      const { pool: app, sent } = pool();
      const db = createGuardedDb(app);
      await withOrg(ORG, () => Promise.all([db.execute(sql`select 1`), db.execute(sql`select 2`)]));
      expect(probeSent(sent)).toBe(1);
    });

    it('says the guard is not in force in these words outside production', async () => {
      const { pool: app } = pool((text) => (/select rolsuper, rolbypassrls/.test(text) ? [] : undefined));
      const db = createGuardedDb(app, () => pool().pool);
      await withOrg(ORG, () => db.execute(sql`select 1`));
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith(
        `[${APP}] THE DATABASE GUARD IS NOT IN FORCE. The role ${ROLE} is not in the database. ${MISSING_ROLE_HINT} ` +
          'Local owner fallback is enabled. ' +
          `${LABEL} checks again every 30 seconds. GET /api/health with the health token shows the reason.`,
      );
    });

    it('refuses in production in these words, and never reaches the owner pool', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      const { pool: app } = pool((text) => (/select rolsuper, rolbypassrls/.test(text) ? [] : undefined));
      const owner = pool();
      const db = createGuardedDb(app, () => owner.pool);
      const refused = await withOrg(ORG, () => db.execute(sql`select 1`)).catch((error: unknown) => error);
      expect((refused as { cause?: unknown }).cause).toBeInstanceOf(DbGuardError);
      expect((refused as { cause: Error }).cause.message).toBe(REFUSAL);
      await expect(
        withOrg(ORG, () => db.transaction(async (tx) => tx.execute(sql`select 1`))),
      ).rejects.toThrow(REFUSAL);
      expect(owner.sent).toEqual([]);
      expect(owner.connect).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledWith(
        `[${APP}] THE DATABASE GUARD IS NOT IN FORCE. The role ${ROLE} is not in the database. ${MISSING_ROLE_HINT} ` +
          'Workspace queries are blocked. ' +
          `${LABEL} checks again every 30 seconds. GET /api/health with the health token shows the reason.`,
      );
    });

    it('a fresh check for the health page keeps a definite answer and logs a failure', async () => {
      const { pool: app } = pool((text) =>
        /has_table_privilege/.test(text) ? [{ ok: false, protected: true }] : undefined,
      );
      const found = await refreshGuardRole(app);
      expect(found).toMatchObject({ ready: false, definite: true });
      expect(dbGuardInForce(app)).toEqual({ requested: true, active: false, check: found });
      expect(logged).toHaveBeenCalledTimes(1);
    });

    it('a fresh check that is unsure forgets the answer it had', async () => {
      let lost = false;
      const { pool: app } = pool((text) =>
        lost && /from pg_roles r/.test(text) ? new Error('connection lost') : undefined,
      );
      await refreshGuardRole(app);
      expect(dbGuardInForce(app).active).toBe(true);
      lost = true;
      await expect(refreshGuardRole(app)).resolves.toMatchObject({ ready: false, definite: false });
      expect(dbGuardInForce(app)).toEqual({ requested: true, active: false, check: null });
    });
  });
});
