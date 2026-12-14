import { it, expect } from 'vitest';
import { sql } from 'drizzle-orm';
import { databaseReady, createTestOrg } from './programs/test-support';
import { catalogKinds, writeCatalog } from './catalog';
import { catalogCoverage, nativeCodes, setNativeCode } from './native-catalog';

it.skipIf(
  !(await databaseReady(['core.catalog_bindings', 'pm.attachments', 'crew.people', 'pulse.vas_services'])),
)(
  'uses exact native codes, keeps private data local and rejects a stale or cross-tenant assignment',
  async () => {
    const a = await createTestOrg('native'),
      b = await createTestOrg('foreign');
    const native = crypto.randomUUID(),
      parent = crypto.randomUUID();
    try {
      await a.query(
        "insert into crew.sites(id,org_id,code,name,timezone,week_start) values($1,$2,'SHOP','Shop','UTC',1)",
        [parent, a.orgId],
      );
      await a.query(
        "insert into crew.people(id,org_id,home_site_id,first_name,last_name,number) values($1,$2,$3,'QA','Tester','123')",
        [native, a.orgId, parent],
      );
      await a.query("insert into pulse.vas_services(id,org_id,code,name) values($1,$2,'LOCAL','Private')", [
        native,
        a.orgId,
      ]);
      await a.query("insert into pm.projects(id,org_id,key,name,position) values($1,$2,'XYZ','Test','a1')", [
        parent,
        a.orgId,
      ]);
      await a.query(
        "insert into pm.attachments(id,org_id,project_id,name,content_type,size_bytes,storage,data) values($1,$2,$3,'Private','text/plain',1,'db','x')",
        [native, a.orgId, parent],
      );
      for (const kind of catalogKinds) {
        const code = kind.toUpperCase(),
          input = { kind, code, name: 'Shared', archived: false, version: 0 };
        await writeCatalog(a.db, a, input);
        const link = (next: string | null, expected: string | null) =>
          a.db.transaction(async (tx) => {
            if (kind === 'service') {
              await tx.execute(sql`set local role pulse_app`);
              await tx.execute(sql`select set_config('pulse.org_id',${a.orgId},true)`);
            }
            if (kind === 'department') {
              await tx.execute(sql`set local role crew_app`);
              await tx.execute(sql`select set_config('crew.org_id',${a.orgId},true)`);
            }
            return setNativeCode(tx, a, kind, native, next, expected);
          });
        const coverage = () => catalogCoverage(a.db, a, kind);
        expect(await coverage()).toEqual({ total: 1, unassigned: 1, archived: 0 });
        expect(await catalogCoverage(b.db, b, kind)).toEqual({ total: 0, unassigned: 0, archived: 0 });
        await expect(catalogCoverage(a.db, { ...a, userId: b.userId }, kind)).rejects.toThrow('denied');
        expect(await link(kind, null)).toBe(true);
        expect(await coverage()).toEqual({ total: 1, unassigned: 0, archived: 0 });
        expect(await link('OTHER', null)).toBe(false);
        expect(await setNativeCode(b.db, b, kind, native, code, null)).toBe(false);
        expect((await nativeCodes(b.db, b.orgId, kind, [native])).size).toBe(0);
        await writeCatalog(a.db, a, { ...input, archived: true, version: 1 });
        expect((await nativeCodes(a.db, a.orgId, kind, [native])).get(native)).toBe(code);
        expect(await coverage()).toEqual({ total: 1, unassigned: 0, archived: 1 });
        expect(await link('MISSING', code)).toBe(false);
        expect((await nativeCodes(a.db, a.orgId, kind, [native])).get(native)).toBe(code);
        expect(await link(null, code)).toBe(true);
        expect(await link(code, null)).toBe(false);
      }
    } finally {
      await a.destroy();
      await b.destroy();
    }
  },
);
