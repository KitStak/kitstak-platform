/**
 * The background job rule (SUBSCRIPTION_LIFECYCLE.md LC-2, OR-41): a job runs for an org only at
 * full access. View only, locked and a failed access read are skipped with one log line, and the
 * check never throws. Offline fixtures can opt out of reads.
 */
import { describe, expect, it, vi } from 'vitest';
import { jobAccess, jobMayRun, type JobLog } from './jobs';
import type { ModuleAccess } from './read';

const ORG = '11111111-1111-4111-8111-111111111111';
const GATED = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
const ALLOW_ALL = { NODE_ENV: 'test', ENTITLEMENTS_DEV_ALLOW_ALL: '1' } as NodeJS.ProcessEnv;

function spyLog() {
  const info = vi.fn<JobLog['info']>();
  const error = vi.fn<JobLog['error']>();
  return { info, error } satisfies JobLog;
}

const reads = (access: ModuleAccess) => vi.fn(async () => access);
const fails = () =>
  vi.fn(async (): Promise<ModuleAccess> => {
    throw new Error('connection refused');
  });

describe('jobAccess', () => {
  it('runs at full access', async () => {
    expect(await jobAccess(reads('full'), GATED)).toEqual({ run: true, access: 'full' });
  });

  it('does not run in view only or locked, and says which', async () => {
    expect(await jobAccess(reads('read_only'), GATED)).toEqual({ run: false, access: 'read_only' });
    expect(await jobAccess(reads('locked'), GATED)).toEqual({ run: false, access: 'locked' });
  });

  it('does not run when the read fails, and keeps the error apart from a level', async () => {
    const error = new Error('connection refused');
    const gate = await jobAccess(async () => {
      throw error;
    }, GATED);
    expect(gate).toEqual({ run: false, access: null, error });
  });

  it('does not run when the read throws before it returns a promise', async () => {
    const gate = await jobAccess(() => {
      throw new Error('bad config');
    }, GATED);
    expect(gate).toMatchObject({ run: false, access: null });
  });

  it('runs offline without a read when ENTITLEMENTS_DEV_ALLOW_ALL is on', async () => {
    for (const value of ['1', 'true', ' TRUE ']) {
      const read = fails();
      expect(await jobAccess(read, { ENTITLEMENTS_DEV_ALLOW_ALL: value } as NodeJS.ProcessEnv)).toEqual({
        run: true,
        access: 'full',
      });
      expect(read).not.toHaveBeenCalled();
    }
  });

  it.each([{ NODE_ENV: 'production' }, { VERCEL_ENV: 'preview' }, { VERCEL_ENV: 'production' }])(
    'respects organization switches and read failures with billing bypassed in %o',
    async (host) => {
      const env = { ...ALLOW_ALL, ...host } as NodeJS.ProcessEnv;
      expect(await jobAccess(reads('locked'), env)).toEqual({ run: false, access: 'locked' });
      expect(await jobAccess(reads('read_only'), env)).toEqual({ run: false, access: 'read_only' });
      expect(await jobAccess(fails(), env)).toMatchObject({ run: false, access: null });
      expect(await jobAccess(reads('full'), env)).toEqual({ run: true, access: 'full' });
    },
  );

  it('reads when the switch is set to anything else', async () => {
    const read = reads('read_only');
    expect(await jobAccess(read, { ENTITLEMENTS_DEV_ALLOW_ALL: '0' } as NodeJS.ProcessEnv)).toMatchObject({
      run: false,
    });
    expect(read).toHaveBeenCalledOnce();
  });
});

describe('jobMayRun', () => {
  const input = (readAccess: () => Promise<ModuleAccess>, log: JobLog, env = GATED) => ({
    module: 'crew' as const,
    orgId: ORG,
    job: 'scheduler tick',
    readAccess,
    log,
    env,
  });

  it('full access: true, nothing logged', async () => {
    const log = spyLog();
    expect(await jobMayRun(input(reads('full'), log))).toBe(true);
    expect(log.info).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it('view only: false, with an info line naming the level', async () => {
    const log = spyLog();
    expect(await jobMayRun(input(reads('read_only'), log))).toBe(false);
    expect(log.info).toHaveBeenCalledWith('[crew] scheduler tick skipped: crew is read_only for this org', {
      orgId: ORG,
    });
    expect(log.error).not.toHaveBeenCalled();
  });

  it('locked: false, with an info line naming the level', async () => {
    const log = spyLog();
    expect(await jobMayRun(input(reads('locked'), log))).toBe(false);
    expect(log.info).toHaveBeenCalledWith('[crew] scheduler tick skipped: crew is locked for this org', {
      orgId: ORG,
    });
  });

  it('a failed read: false, never throws, with an error line', async () => {
    const log = spyLog();
    await expect(jobMayRun(input(fails(), log))).resolves.toBe(false);
    expect(log.error).toHaveBeenCalledWith('[crew] scheduler tick skipped: the access read failed', {
      orgId: ORG,
      error: 'connection refused',
    });
    expect(log.info).not.toHaveBeenCalled();
  });

  it('allow all: true without a read', async () => {
    const log = spyLog();
    const read = fails();
    expect(await jobMayRun(input(read, log, ALLOW_ALL))).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it('logs to the console when no log is given', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      expect(
        await jobMayRun({
          module: 'projects',
          orgId: ORG,
          job: 'program sweep',
          readAccess: reads('read_only'),
          env: GATED,
        }),
      ).toBe(false);
      expect(info).toHaveBeenCalledWith(
        '[projects] program sweep skipped: projects is read_only for this org',
        {
          orgId: ORG,
        },
      );
    } finally {
      info.mockRestore();
    }
  });
});
