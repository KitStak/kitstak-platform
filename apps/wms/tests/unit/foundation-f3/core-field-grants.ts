import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import type { SeededDb } from './fixtures';
// The two roles share the viewer's warehouse and client. Only one grants access.
// The other role contains field denials and must never grant list access.
const read = randomUUID();
const mask = randomUUID();
export async function setupCore(t: SeededDb) {
  const { pg, ids } = t;
  await pg.exec(readFileSync('../../packages/db/drizzle/0022_core_roles.sql', 'utf8'));
  for (const role of [read, mask]) {
    await pg.query(
      "insert into core.roles(id,org_id,app,label) select $1,organization_id,'wms',$2 from core.member where user_id=$3",
      [role, role === read ? 'Read' : 'Mask', ids.viewer],
    );
    await assign(t, role);
  }
  await pg.query(
    "insert into core.role_permissions(role_id,permission,effect) values($1,'wms.shipment_orders.view','grant')",
    [read],
  );
  vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
}
async function assign({ pg, ids }: SeededDb, role: string) {
  await pg.query(
    "insert into core.member_roles(org_id,user_id,app,role_id,scopes) select organization_id,user_id,'wms',$1,$2 from core.member where user_id=$3",
    [role, { warehouse: [ids.wh1], client: [ids.c1] }, ids.viewer],
  );
}
export async function restore(t: SeededDb) {
  await assign(t, read);
}
export async function setFields(t: SeededDb, fields: readonly string[]) {
  await t.pg.query('delete from core.role_permissions where role_id=$1', [mask]);
  for (const field of fields)
    await t.pg.query("insert into core.role_permissions(role_id,permission,effect) values($1,$2,'deny')", [
      mask,
      'wms.' + field,
    ]);
}
export async function revoke(t: SeededDb) {
  await t.pg.query('delete from core.member_roles where role_id=$1', [read]);
}
