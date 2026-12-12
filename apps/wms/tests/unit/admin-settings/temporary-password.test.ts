/**
 * A temporary password (the user import, Reset Password) must pass the password policy for the
 * person it is made for. It used to be ten random characters and a fixed "Ka7!", so the random part
 * could spell a short email name (about once in 2,700 imports for "sup@x.io", which failed CI on the
 * F-121 test), an email name of "ka7" was refused every time, and a policy minimum above 14 was
 * never met.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { AuthContext } from '@/server/auth/context';
import { PERMISSION_KEYS } from '@/server/auth/permission-catalog';
import {
  DEFAULT_PASSWORD_POLICY,
  passwordPolicySchema,
  validatePassword,
} from '@/server/auth/password-policy';
import * as schema from '@/server/db/schema';
import { generateTemporaryPassword } from '@/server/repositories/users';
import { importUserRow } from '@/server/repositories/users-import';
import { createWorld, type World } from '../foundation/domain/fixtures';

describe('generateTemporaryPassword', () => {
  it('never spells the email name, even one the old fixed ending held', () => {
    for (const email of ['ka7@x.io', 'sup@x.io', 'abc@x.io']) {
      for (let i = 0; i < 300; i += 1) {
        const password = generateTemporaryPassword({ email }, DEFAULT_PASSWORD_POLICY);
        expect(validatePassword(password, DEFAULT_PASSWORD_POLICY, { email })).toEqual([]);
        expect(password).toHaveLength(14);
      }
    }
  });

  it('meets a policy minimum longer than 14 characters', () => {
    const policy = passwordPolicySchema.parse({ minLength: 24 });
    const password = generateTemporaryPassword({ email: 'ka7@x.io' }, policy);
    expect(password).toHaveLength(24);
    expect(validatePassword(password, policy, { email: 'ka7@x.io' })).toEqual([]);
  });

  it('has an upper case letter, a lower case letter, a digit and a symbol', () => {
    for (let i = 0; i < 100; i += 1) {
      const password = generateTemporaryPassword();
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[0-9]/);
      expect(password).toMatch(/[^A-Za-z0-9]/);
    }
  });
});

describe('the user import makes a temporary password the policy accepts', () => {
  let w: World;

  beforeEach(async () => {
    w = await createWorld();
    const roleId = (
      await w.db
        .insert(schema.roles)
        .values({ key: 'floor', name: 'Floor', category: 'Operation' })
        .returning({ id: schema.roles.id })
    )[0].id;
    await w.db.insert(schema.rolePermissions).values({ roleId, permission: 'inventory.count_plans.view' });
    // The company asks for more than the 14 characters a temporary password used to have.
    await w.db
      .update(schema.companySettings)
      .set({ passwordPolicy: passwordPolicySchema.parse({ minLength: 20 }) })
      .where(eq(schema.companySettings.id, 'company'));
  });
  afterEach(() => w.close());

  it('adds a person whose email name the old fixed ending held', async () => {
    const auth = {
      scope: { warehouseIds: [w.warehouseId], clientIds: 'all' },
      viewScope: { warehouseIds: [w.warehouseId], clientIds: 'all' },
      permissions: new Set(PERMISSION_KEYS),
      restrictions: [],
      roleKeys: ['admin'],
      user: { id: w.userId, name: 'Admin', email: 'admin@test.io', role: 'admin', userType: 'Operation' },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
    const result = await importUserRow(
      w.db,
      auth,
      { userId: w.userId, source: 'Web' },
      { email: 'ka7@x.io', name: 'Kay Seven', roleName: 'Floor', defaultWarehouseCode: 'MLT1' },
    );
    const [row] = await w.db.select().from(schema.users).where(eq(schema.users.id, result.entityId));
    expect(row?.email).toBe('ka7@x.io');
  });
});
