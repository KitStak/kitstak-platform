/** `GET /api/users/options` — roles, warehouses (caller scope), clients and users for the user wizard and filters. */
import { asc } from '@/server/db/order';
import { defineRoute } from '@/server/api/define-route';
import * as s from '@/server/db/schema';

/** Holders of one of these get the whole answer. Someone who may only create templates gets the clients. */
const DIRECTORY_PERMISSIONS = [
  'settings.users.view',
  'settings.roles.view',
  'settings.printouts_labels.view',
  'settings.screen_configuration.view',
] as const;

export const GET = defineRoute({
  permission: [
    'settings.users.view',
    'settings.roles.view',
    'settings.printouts_labels.view',
    'settings.printouts_labels.create',
    'settings.screen_configuration.view',
  ],
  handler: async ({ db, auth }) => {
    const clients = (
      await db
        .select({ id: s.clients.id, code: s.clients.code, name: s.clients.name })
        .from(s.clients)
        .orderBy(asc(s.clients.name))
    ).filter((c) => auth.scope.clientIds === 'all' || auth.scope.clientIds.includes(c.id));
    const everyClient = auth.scope.clientIds === 'all';
    if (!DIRECTORY_PERMISSIONS.some((key) => auth.permissions.has(key)))
      return { roles: [], warehouses: [], clients, everyClient, users: [] };
    const roles = await db
      .select({
        id: s.roles.id,
        key: s.roles.key,
        name: s.roles.name,
        category: s.roles.category,
        description: s.roles.description,
        isSystem: s.roles.isSystem,
      })
      .from(s.roles)
      .orderBy(asc(s.roles.name));
    const warehouses = (
      await db
        .select({ id: s.warehouses.id, code: s.warehouses.code, name: s.warehouses.name })
        .from(s.warehouses)
        .orderBy(asc(s.warehouses.code))
    ).filter((w) => auth.scope.warehouseIds.includes(w.id));
    const users = await db
      .select({ id: s.users.id, name: s.users.name, email: s.users.email })
      .from(s.users)
      .orderBy(asc(s.users.name));
    return {
      roles: roles.map((r) => ({ ...r, isSystem: Boolean(r.isSystem) })),
      warehouses,
      clients,
      everyClient,
      users,
    };
  },
});
