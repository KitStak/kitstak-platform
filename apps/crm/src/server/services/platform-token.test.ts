import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@/server/rbac';
import {
  collectIds,
  isPlatformBearer,
  normalizeRoute,
  PLATFORM_SCOPE_PERMISSIONS,
  platformPermissions,
  wantsDryRun,
} from './platform-token-model';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('platform token model', () => {
  it('tells platform tokens apart from CRM tokens before any lookup', () => {
    expect(isPlatformBearer(new Headers({ authorization: 'Bearer ks_pat_abc' }))).toBe(true);
    expect(isPlatformBearer(new Headers({ authorization: 'bearer   ks_pat_' }))).toBe(true);
    expect(isPlatformBearer(new Headers({ authorization: 'Bearer ks_live_abc' }))).toBe(false);
    expect(isPlatformBearer(new Headers())).toBe(false);
  });

  it('never grants deletes, sharing, people, settings, exports, webhooks or tokens', () => {
    const granted = platformPermissions(['crm:read', 'crm:write']);
    for (const permission of [
      'item:delete',
      'board:delete',
      'workspace:delete',
      'org:delete',
      'board:share',
      'workspace:write',
      'member:invite',
      'member:update',
      'member:remove',
      'team:write',
      'org:update',
      'org:billing',
      'data:export',
      'data:import',
      'webhook:manage',
      'api_token:manage',
      'audit:read',
      'automation:write',
      'dashboard:write',
    ] as const) {
      expect(PERMISSIONS).toContain(permission);
      expect(granted.has(permission), permission).toBe(false);
    }
  });

  it('gives a read token no write permission, and other apps nothing', () => {
    expect(
      [...platformPermissions(['crm:read'])].filter((permission) => !permission.endsWith(':read')),
    ).toEqual([]);
    expect(platformPermissions(['projects:write', 'pulse:write']).size).toBe(0);
    expect(PLATFORM_SCOPE_PERMISSIONS['crm:write']).toContain('item:write');
  });

  it('logs the route by parameter name: no ids, no query, no text a caller put in the path', () => {
    expect(normalizeRoute('POST', `https://crm.test/api/v1/boards/${A}/items?q=secret`, { boardId: A })).toBe(
      'POST /api/v1/boards/:boardId/items',
    );
    expect(
      normalizeRoute('POST', 'https://crm.test/api/v1/boards/my%20secret/items', { boardId: 'my secret' }),
    ).toBe('POST /api/v1/boards/:boardId/items');
    expect(normalizeRoute('POST', 'https://crm.test/api/v1/boards/%E0%A4%A/items', {})).toContain(
      'POST /api/v1/boards/',
    );
  });

  it('collects record ids only, never values', () => {
    expect(collectIds({ boardId: A, token: 'abc' }, { id: B, name: 'Secret name' })).toEqual({
      path: { boardId: A },
      ids: [B],
    });
    expect(collectIds({}, [{ id: A }, { id: 'not-a-uuid' }, null]).ids).toEqual([A]);
    expect(collectIds({}, null).ids).toEqual([]);
  });

  it('reads the dry run header strictly', () => {
    expect(wantsDryRun(new Headers({ 'x-kitstak-dry-run': '1' }))).toBe(true);
    expect(wantsDryRun(new Headers({ 'x-kitstak-dry-run': 'TRUE' }))).toBe(true);
    expect(wantsDryRun(new Headers({ 'x-kitstak-dry-run': '0' }))).toBe(false);
    expect(wantsDryRun(new Headers())).toBe(false);
    // Anything unclear counts as a dry run, so a typo never writes.
    expect(wantsDryRun(new Headers({ 'x-kitstak-dry-run': 'yes' }))).toBe(true);
  });
});
