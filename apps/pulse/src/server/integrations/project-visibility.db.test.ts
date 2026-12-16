import { randomUUID } from 'node:crypto';
import { jobsBilledThroughPrograms } from '@/server/domain/sync-ledger';
import { expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
import { tableExists } from './detect';
import { getProjects, projectTimeByDay, searchProjects, tasksOfProjects } from './projects';
import {
  listProgramsForPicker,
  programDirectory,
  programTaskNames,
  programVariants,
  programTimeByPerson,
  readPrograms,
} from './programs';
import { searchRecords } from './records';

const ready = (await databaseReady()) && (await tableExists('pm.program_settings'));

it.skipIf(!ready)(
  'T-08 Pulse rechecks Projects grants on search, links, tasks, time and programs',
  async () => {
    const org = await createTestOrg('pulse-project-scope');
    try {
      const owner = await org.member('owner');
      const member = await org.member('member');
      const seed = async (key: string, visibility: string, kind = 'project') => {
        const [p] = await org.query<{ id: string }>(
          'insert into pm.projects(org_id,key,name,visibility,position,kind) values($1,$2,$2,$3,$2,$4) returning id',
          [org.orgId, key, visibility, kind],
        );
        return p!.id;
      };
      const open = await seed('OPEN', 'org');
      const hidden = await seed('HID', 'private');
      const program = await seed('PRG', 'private', 'program');
      const ids = [open, hidden];
      const billedJob = randomUUID();
      await org.query(
        "insert into core.record_links(org_id,from_type,from_id,to_type,to_id,relation) values ($1,'pm_program',$2,'pulse_job',$3,'bills_to')",
        [org.orgId, program, billedJob],
      );
      await org.query(
        "insert into pm.program_variants(org_id, program_id, key, name, position) values($1,$2,'RED','Red','a0')",
        [org.orgId, program],
      );
      const labor = () =>
        programTimeByPerson(owner, {
          programId: program,
          timezone: 'UTC',
          from: '2000-01-01',
          to: '2100-01-01',
        });
      for (const id of [...ids, program]) {
        await org.query(
          `with s as (
        insert into pm.statuses (org_id,project_id,name,category,position) values($1,$2,'Todo','todo','a0') returning id
      ), t as (
        insert into pm.tasks(org_id,project_id,number,title,status_id,position)
        select $1,$2,1,'Task',id,'a0' from s returning id
      ) insert into pm.time_entries(org_id,project_id,task_id,user_id,started_at,ended_at,duration_minutes)
        select $1,$2,id,$3,now()-interval '1 hour',now(),60 from t`,
          [org.orgId, id, owner.userId],
        );
      }
      const taskIds = (
        await org.query<{ id: string }>('select id from pm.tasks where org_id=$1', [org.orgId])
      ).map((t) => t.id);
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', '');
      expect(await searchProjects(owner, '')).toHaveLength(2);
      expect(await searchProjects(member, '')).toMatchObject([{ id: open }]);
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'projects');
      expect((await searchProjects(owner, '')).map((p) => p.key)).toEqual([]);
      expect(await searchRecords(member, 'pm_project', 'OPEN')).toEqual([]);
      expect(await getProjects(owner, ids, 'read')).toEqual([]);
      expect(await tasksOfProjects(owner, ids)).toEqual([]);
      expect((await programTaskNames(owner, taskIds)).size).toBe(0);
      expect(await projectTimeByDay(owner, ids, 'UTC')).toEqual([]);
      await expect(projectTimeByDay(owner, ids, 'UTC', { throwOnError: true })).rejects.toThrow();
      expect(await listProgramsForPicker(owner)).toEqual([]);
      expect(await programDirectory(owner, { key: 'PRG', use: 'read' })).toEqual([]);
      expect((await readPrograms(owner, [program])).size).toBe(0);
      expect((await programVariants(owner, [program])).size).toBe(0);
      expect(await labor()).toEqual([]);
      expect((await jobsBilledThroughPrograms(owner, [billedJob])).get(billedJob)).toBeNull();
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'projects','projects.admin',$3)",
        [org.orgId, owner.userId, { project: [hidden, program] }],
      );
      expect(await searchProjects(owner, '', 1)).toMatchObject([{ id: hidden }]);
      expect(await searchRecords(owner, 'pm_project', '')).toMatchObject([{ id: hidden }]);
      expect(await getProjects(owner, ids)).toMatchObject([{ id: hidden }]);
      expect(await tasksOfProjects(owner, ids)).toMatchObject([{ projectId: hidden }]);
      expect(await projectTimeByDay(owner, ids, 'UTC')).toMatchObject([{ projectId: hidden, minutes: 60 }]);
      await expect(projectTimeByDay(owner, ids, 'UTC', { throwOnError: true })).rejects.toThrow();
      expect(await projectTimeByDay(owner, [hidden], 'UTC', { throwOnError: true })).toMatchObject([
        { projectId: hidden, minutes: 60 },
      ]);
      await org.query('update pm.time_entries set deleted_at=now() where project_id=$1', [hidden]);
      expect(await projectTimeByDay(owner, [hidden], 'UTC', { throwOnError: true })).toEqual([]);
      expect((await programTaskNames(owner, taskIds)).size).toBe(2);
      expect((await programVariants(owner, [program])).size).toBe(1);
      expect((await jobsBilledThroughPrograms(owner, [billedJob])).get(billedJob)).toBe('PRG');
      expect(await labor()).toMatchObject([{ userId: owner.userId, minutes: 60 }]);
      expect(await listProgramsForPicker(owner)).toMatchObject([{ id: program }]);
      expect(await programDirectory(owner, { ids: [program] })).toMatchObject([{ id: program }]);
      expect((await readPrograms(owner, [program])).has(program)).toBe(true);
      await org.query('update pm.projects set deleted_at=now() where id=$1', [program]);
      expect(await listProgramsForPicker(owner)).toEqual([]);
      expect(await programDirectory(owner, { ids: [program] })).toMatchObject([
        { id: program, deleted: true },
      ]);
      await org.query("update core.member_roles set template='projects.guest' where org_id=$1", [org.orgId]);
      expect(await searchProjects(owner, '')).toEqual([]);
      await org.query(
        "insert into pm.project_members(org_id,user_id,project_id,role) values($1,$2,$3,'viewer'),($1,$2,$4,'viewer')",
        [org.orgId, owner.userId, hidden, open],
      );
      expect(await searchProjects(owner, '')).toMatchObject([{ id: hidden }]);
      await org.query('delete from core.member_roles where org_id=$1', [org.orgId]);
      expect(await searchProjects(owner, '')).toEqual([]);
      expect(await searchProjects({ ...owner, actorKind: 'integration' }, '')).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
);
