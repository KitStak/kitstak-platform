import { ok } from 'node:assert/strict';
import type { PoolClient } from 'pg';

/** Read the rich demo seed on each clone before comparing the same job and permissions. */
export async function pulseHttpFixture(c: PoolClient, northwind: string) {
  const accounts = [
    ['maya', 'owner', 'owner', true],
    ['daniel', 'admin', 'admin', true],
    ['sofia', 'member', 'manager', true],
    ['hannah', 'member', 'supervisor', false],
    ['aisha', 'viewer', 'viewer', true],
    ['lucas', 'guest', 'none', false],
  ] as const;
  const members = await c.query(
    `select u.email,m.role as workspace,r.role as pulse,r.sees_money
     from core.member m join core."user" u on u.id=m.user_id
     join pulse.member_roles r on r.user_id=m.user_id and r.org_id=m.organization_id
     where m.organization_id=$1 and u.email=any($2::text[])`,
    [northwind, accounts.map(([alias]) => alias + '@northwind-robotics.example')],
  );
  ok(members.rowCount === accounts.length, 'Incomplete Pulse seed');
  for (const [alias, workspace, pulse, money] of accounts) {
    const row = members.rows.find((item) => item.email === alias + '@northwind-robotics.example');
    ok(
      row?.workspace === workspace && row.pulse === pulse && row.sees_money === money,
      'Unexpected Pulse membership',
    );
  }
  const missingJobId = '00000000-0000-4000-8000-000000000000';
  const result = await c.query<{ id: string }>(
    `select id from pulse.jobs where org_id=$1 and status='active'
     and deleted_at is null and archived_at is null
     and not exists(select from pulse.jobs where org_id=$1 and id=$2)
     order by id limit 1`,
    [northwind, missingJobId],
  );
  const jobId = result.rows[0]?.id;
  ok(jobId, 'Unexpected Pulse job fixture');
  return { jobId, missingJobId };
}
