import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';
import { sharedDirectory, saveSharedEntry, type DirectoryChange } from './shared-directory';

it.skipIf(!(await databaseReady(['core.contacts', 'core.addresses'])))(
  'keeps shared business records scoped, versioned, explicit and separate from private contacts',
  async () => {
    const a = await createTestOrg('shared-directory'),
      b = await createTestOrg('other-directory');
    try {
      const id = crypto.randomUUID(),
        owner = { kind: 'customer' as const, id };
      await a.query(
        "insert into core.customers(org_id,id,code,name,contact_email) values($1,$2,'QA','QA','private@example.test')",
        [a.orgId, id],
      );
      expect((await sharedDirectory(a.db, a)).entries).toEqual([]);
      const contact: DirectoryChange = {
        owner,
        kind: 'contact',
        sourceKey: crypto.randomUUID(),
        version: 0,
        name: 'Public',
        archive: false,
        email: 'qa@example.test',
      };
      const save = (row: DirectoryChange) => saveSharedEntry(a.db, a, row);
      await expect(saveSharedEntry(b.db, b, contact)).rejects.toThrow('Inactive');
      await expect(sharedDirectory(a.db, { orgId: a.orgId, userId: b.userId })).rejects.toThrow('denied');
      await save(contact);
      await expect(save(contact)).rejects.toThrow();
      await save({ ...contact, sourceKey: crypto.randomUUID(), name: 'Shared mailbox' });
      const address: DirectoryChange = {
        kind: 'address',
        owner,
        purpose: 'billing',
        country: 'GB',
        locality: 'York',
        line1: '1 Road',
        sourceKey: crypto.randomUUID(),
        version: 0,
        archive: false,
      };
      await save(address);
      await expect(save({ ...address, sourceKey: crypto.randomUUID() })).rejects.toThrow();
      await save({ ...address, purpose: 'shipping', sourceKey: crypto.randomUUID() });
      await save({ ...address, version: 1, line1: '2 Road' });
      await expect(save({ ...address, version: 1 })).rejects.toThrow('changed');
      expect(
        await a.query(
          "select snapshot->>'line1' original from core.directory_history where org_id=$1 and snapshot->>'purpose'='billing' and version=1",
          [a.orgId],
        ),
      ).toEqual([{ original: '1 Road' }]);
      await save({ ...contact, version: 1, archive: true });
      expect((await sharedDirectory(a.db, a)).entries).toHaveLength(3);
      expect((await sharedDirectory(b.db, b)).entries).toHaveLength(0);
      await a.query("update core.member set role='deactivated:owner' where organization_id=$1", [a.orgId]);
      await expect(sharedDirectory(a.db, a)).rejects.toThrow('denied');
    } finally {
      await Promise.all([a.destroy(), b.destroy()]);
    }
  },
);
