import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { matrixOrgMetadata } from './fixtures';
import {
  loadPreviewDatabaseCheck,
  matrixOrgProblem,
  previewArgs,
  previewDatabaseProblem,
  previewExitCode,
  runThenRestore,
  type SignalSource,
} from './preview-safety';

// Shapes only: the refs are the public project refs of deploy/preview-db.mjs, the passwords made up.
const PREVIEW =
  'postgres://postgres.umnaggtdhbchktjuqwef:not-a-password@aws-1-us-west-1.pooler.supabase.com:5432/postgres';
const PRODUCTION =
  'postgres://postgres.uvrcwgyzbtcujcbdwjom:not-a-password@aws-1-us-west-1.pooler.supabase.com:5432/postgres';

describe('previewDatabaseProblem (deploy/preview-db.mjs)', () => {
  it('loads the real check', async () => {
    expect(typeof (await loadPreviewDatabaseCheck())).toBe('function');
  });

  it('lets only the preview session pooler through', async () => {
    expect(await previewDatabaseProblem(PREVIEW)).toBeNull();
  });

  it('refuses a production address', async () => {
    expect(await previewDatabaseProblem(PRODUCTION)).toMatch(/production/);
    // The production ref anywhere in the address, also as the direct host.
    expect(
      await previewDatabaseProblem('postgres://postgres:x@db.uvrcwgyzbtcujcbdwjom.supabase.co:5432/postgres'),
    ).toMatch(/production/);
  });

  it('refuses any address that is not the preview database', async () => {
    for (const url of [
      'postgres://postgres:postgres@127.0.0.1:5544/kitstak',
      'postgres://postgres.someotherprojectref:x@aws-1-us-west-1.pooler.supabase.com:5432/postgres',
      `${PREVIEW}?host=db.example.com`,
      PREVIEW.replace(':5432', ':6543'),
      '',
      undefined,
    ]) {
      const problem = await previewDatabaseProblem(url);
      expect(problem, String(url)).not.toBeNull();
      // It names the runner's variable and never echoes the address.
      expect(problem).not.toContain('not-a-password');
      expect(problem).not.toContain('PREVIEW_DATABASE_URL');
    }
  });

  it('fails closed when the check cannot load, throws or answers oddly', async () => {
    const cannotLoad = () => Promise.reject(new Error('missing'));
    expect(await previewDatabaseProblem(PREVIEW, cannotLoad)).toMatch(/could not be loaded/);
    expect(
      await loadPreviewDatabaseCheck('data:text/javascript,export const other = 1;').catch(() => 'refused'),
    ).toBe('refused');
    const throws = () =>
      Promise.resolve(() => {
        throw new Error('boom');
      });
    expect(await previewDatabaseProblem(PREVIEW, throws)).toMatch(/failed to run/);
    const odd = () => Promise.resolve((() => ({ ok: 'yes' })) as never);
    expect(await previewDatabaseProblem(PREVIEW, odd)).not.toBeNull();
  });
});

describe('matrixOrgProblem', () => {
  const fixture = {
    slug: 'matrix-preview-0a1b2c3d4e',
    metadata: matrixOrgMetadata(),
    ownerEmails: ['matrix-preview-0a1b2c3d4e@example.test'],
  };

  it('accepts an org made by createMatrixOrg', () => {
    expect(matrixOrgProblem(fixture)).toBeNull();
  });

  it('refuses a customer whose slug starts with matrix-', () => {
    // Portal's slugify("Matrix Foods") and a name that even ends in ten digits.
    expect(
      matrixOrgProblem({ slug: 'matrix-foods', metadata: null, ownerEmails: ['owner@matrixfoods.com'] }),
    ).toMatch(/slug/);
    expect(
      matrixOrgProblem({
        slug: 'matrix-foods-0123456789',
        metadata: null,
        ownerEmails: ['owner@matrixfoods.com'],
      }),
    ).toMatch(/owner/);
  });

  it('wants every owner at the slug address and the marker', () => {
    expect(matrixOrgProblem({ ...fixture, ownerEmails: [] })).toMatch(/owner/);
    expect(
      matrixOrgProblem({ ...fixture, ownerEmails: [...fixture.ownerEmails, 'someone@kitstak.com'] }),
    ).toMatch(/owner/);
    expect(matrixOrgProblem({ ...fixture, metadata: null })).toMatch(/marker/);
    expect(matrixOrgProblem({ ...fixture, metadata: '{"configMatrix":"T-07"}' })).toMatch(/marker/);
    expect(matrixOrgProblem({ ...fixture, metadata: 'not json' })).toMatch(/marker/);
    expect(matrixOrgProblem({ ...fixture, slug: 'matrix-preview-0A1B2C3D4E' })).toMatch(/slug/);
    expect(matrixOrgProblem({ ...fixture, slug: 'matrix-preview-0a1b2c3d4e-x' })).toMatch(/slug/);
  });
});

class Signals extends EventEmitter implements SignalSource {}

describe('runThenRestore', () => {
  it('restores after a normal end', async () => {
    let restores = 0;
    const run = await runThenRestore({
      run: async () => 'done',
      restore: async () => void (restores += 1),
      signals: new Signals(),
      log: () => undefined,
    });
    expect(run).toMatchObject({ value: 'done', error: null, signal: null, restored: true });
    expect(restores).toBe(1);
  });

  it('restores after an error and reports it', async () => {
    const boom = new Error('boom');
    let restores = 0;
    const run = await runThenRestore({
      run: async () => {
        throw boom;
      },
      restore: async () => void (restores += 1),
      signals: new Signals(),
      log: () => undefined,
    });
    expect(run).toMatchObject({ value: null, error: boom, restored: true });
    expect(restores).toBe(1);
  });

  it('stops on SIGINT, restores after the run returns, once, and stops listening', async () => {
    const signals = new Signals();
    const order: string[] = [];
    const run = await runThenRestore({
      run: async (abort) => {
        signals.emit('SIGINT');
        signals.emit('SIGTERM'); // a second signal does not restore twice
        expect(abort.aborted).toBe(true);
        order.push('write still in flight');
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push('run returned');
        throw abort.reason;
      },
      restore: async () => void order.push('restore'),
      signals,
      log: () => undefined,
    });
    expect(run).toMatchObject({ value: null, error: null, signal: 'SIGINT', restored: true });
    expect(order).toEqual(['write still in flight', 'run returned', 'restore']);
    expect(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('reports a failed restore', async () => {
    const lost = new Error('connection lost');
    const run = await runThenRestore({
      run: async () => 'done',
      restore: async () => {
        throw lost;
      },
      signals: new Signals(),
      log: () => undefined,
    });
    expect(run).toMatchObject({ restored: false, restoreError: lost });
  });
});

describe('previewExitCode', () => {
  it('makes a failed restore the loudest outcome', () => {
    expect(previewExitCode({ restored: false, signal: null, error: null, wrong: 0 })).toBe(3);
    expect(previewExitCode({ restored: false, signal: 'SIGINT', error: null, wrong: 4 })).toBe(3);
  });

  it('names signals, errors and wrong answers', () => {
    expect(previewExitCode({ restored: true, signal: 'SIGINT', error: null, wrong: 0 })).toBe(130);
    expect(previewExitCode({ restored: true, signal: 'SIGTERM', error: null, wrong: 0 })).toBe(143);
    expect(previewExitCode({ restored: true, signal: null, error: new Error('x'), wrong: 0 })).toBe(2);
    expect(previewExitCode({ restored: true, signal: null, error: null, wrong: 2 })).toBe(1);
    expect(previewExitCode({ restored: true, signal: null, error: null, wrong: 0 })).toBe(0);
  });
});

describe('previewArgs', () => {
  it('drops the separator pnpm passes on, and only that', () => {
    expect(previewArgs(['--', '--org', 'x'])).toEqual(['--org', 'x']);
    expect(previewArgs(['--org', 'x'])).toEqual(['--org', 'x']);
    expect(previewArgs(['--org', '--'])).toEqual(['--org', '--']);
  });
});
