import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { pendingInvitations } from './pending-invitations';
import { requestActor } from './request-actor';

const session = {
  user: { id: crypto.randomUUID(), emailVerified: true },
  session: { token: 'synthetic-session' },
};

describe('pending invitation discovery', () => {
  it.each(['crew', 'pulse', 'ledger'])(
    'binds the verified actor and token on the restricted %s login',
    async (app) => {
      const execute = vi.fn(async (query: SQL) => {
        expect(requestActor()).toBe(session.user.id);
        const { sql, params } = new PgDialect().sqlToQuery(query);
        expect(sql).toContain('from core.pending_invitations($1::text)');
        expect(params).toEqual([session.session.token]);
        return { rows: [{ id: 'id', org_name: 'Example', inviter_name: null, secret: 'ignored' }] };
      });
      expect(
        await pendingInvitations({ execute }, `postgres://kitstak_${app}.test@localhost/db`, session),
      ).toEqual([{ id: 'id', orgName: 'Example', inviterName: null }]);
      expect(requestActor()).toBeUndefined();
    },
  );

  it('never retries restricted errors as owner or sends a session parameter to the UI', async () => {
    const execute = vi.fn(async () => {
      throw new Error(session.session.token);
    });
    expect(await pendingInvitations({ execute }, 'postgres://kitstak_crew@localhost/db', session)).toEqual(
      [],
    );
    expect(execute).toHaveBeenCalledOnce();
  });

  it('skips lookup for unverified accounts and missing sessions', async () => {
    const execute = vi.fn();
    const url = 'postgres://kitstak_ledger@localhost/db';
    await pendingInvitations({ execute }, url, {
      ...session,
      user: { ...session.user, emailVerified: false },
    });
    await pendingInvitations({ execute }, url, { ...session, session: { token: '' } });
    expect(execute).not.toHaveBeenCalled();
  });
});
