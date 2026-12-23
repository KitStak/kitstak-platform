import { expect, it } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';
import {
  addSharedCustomer,
  sharedDirectory,
  saveSharedEntry,
  type CustomerDatabase,
  type DirectoryChange,
} from './shared-directory';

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
      const result = await save(contact);
      expect(await save(contact)).toEqual(result);
      await expect(save({ ...contact, name: 'Another' })).rejects.toThrow(
        /insert into core.contacts|duplicate key/i,
      );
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
      await expect(save({ ...address, sourceKey: crypto.randomUUID() })).rejects.toThrow(
        /insert into core.addresses|duplicate key/i,
      );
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

it.skipIf(!(await databaseReady(['core.contacts', 'core.addresses'])))(
  'supports vendor contacts and facility addresses while refusing stale edits',
  async () => {
    const a = await createTestOrg('directory-owners');
    try {
      const vendor = crypto.randomUUID(),
        site = crypto.randomUUID();
      await a.query("insert into core.vendors(org_id,id,name) values($1,$2,'QA')", [a.orgId, vendor]);
      await a.query("insert into core.facilities(org_id,id,name,timezone) values($1,$2,'Site','UTC')", [
        a.orgId,
        site,
      ]);
      const owner = { kind: 'facility' as const, id: site };
      const contact: DirectoryChange = {
        kind: 'contact',
        sourceKey: crypto.randomUUID(),
        version: 0,
        owner: { kind: 'vendor', id: vendor },
        name: 'QA',
        archive: false,
      };
      const save = (row: DirectoryChange) => saveSharedEntry(a.db, a, row);
      await expect(save({ ...contact, owner })).rejects.toThrow('Select a customer or vendor');
      await save(contact);
      await save({ ...contact, version: 1, name: 'Updated' });
      await expect(save({ ...contact, version: 1, name: 'Stale' })).rejects.toThrow('changed');
      const address: DirectoryChange = {
        kind: 'address',
        sourceKey: crypto.randomUUID(),
        version: 0,
        owner,
        line1: '1 Road',
        country: 'US',
        purpose: 'site',
        locality: 'Town',
        archive: false,
      };
      await save(address);
      await save({ ...address, version: 1, archive: true });
      expect((await sharedDirectory(a.db, a)).entries).toHaveLength(1);
    } finally {
      await a.destroy();
    }
  },
);

// FB-03: with no app that keeps customers, the organization still adds one in Core.
it.skipIf(!(await databaseReady(['core.customers'])))(
  'adds a Core customer for an owner or admin and for nobody else',
  async () => {
    const a = await createTestOrg('core-customer'),
      b = await createTestOrg('core-customer-other');
    // The test handle is a full Drizzle database typed as the narrower Executor.
    const handle = a.db as unknown as CustomerDatabase;
    try {
      const made = await addSharedCustomer(handle, a, {
        name: '  Acme   Freight ',
        contactName: 'Pat',
        email: 'pat@example.test',
        phone: '555 0100',
      });
      expect(
        await a.query(
          'select org_id,code,name,contact_name,contact_email,phone,created_by from core.customers where id=$1',
          [made.id],
        ),
      ).toEqual([
        {
          org_id: a.orgId,
          code: made.code,
          name: 'Acme Freight',
          contact_name: 'Pat',
          contact_email: 'pat@example.test',
          phone: '555 0100',
          created_by: a.userId,
        },
      ]);
      expect(made.code).toMatch(/^[A-Z0-9-]+$/);
      // The new customer can own shared contacts and addresses at once, and only in its own org.
      expect((await sharedDirectory(a.db, a)).owners).toEqual([
        expect.objectContaining({ kind: 'customer', id: made.id }),
      ]);
      expect((await sharedDirectory(b.db, b)).owners).toEqual([]);

      await expect(addSharedCustomer(handle, a, { name: 'acme freight' })).rejects.toThrow('name in use');
      const [first, second] = await Promise.allSettled([
        addSharedCustomer(handle, a, { name: 'Twice' }),
        addSharedCustomer(handle, a, { name: 'Twice' }),
      ]);
      expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
      const other = await addSharedCustomer(handle, a, { name: 'Acme Freight North' });
      expect(other.code).not.toBe(made.code);
      // An archived customer keeps its code, and its name is free again.
      await a.query('update core.customers set deleted_at=now() where id=$1', [made.id]);
      const again = await addSharedCustomer(handle, a, { name: 'Acme Freight' });
      expect([made.code, other.code]).not.toContain(again.code);

      for (const bad of [{ name: '   ' }, { name: 'x'.repeat(201) }, { name: 'Ok', email: 'not an email' }])
        await expect(addSharedCustomer(handle, a, bad)).rejects.toThrow('Invalid customer');

      // Another organization's user, a plain member and a deactivated owner are all refused.
      await expect(
        addSharedCustomer(handle, { orgId: a.orgId, userId: b.userId }, { name: 'Intruder' }),
      ).rejects.toThrow('denied');
      const member = await a.addUser('member');
      await expect(
        addSharedCustomer(handle, { orgId: a.orgId, userId: member }, { name: 'Member' }),
      ).rejects.toThrow('denied');
      await a.query("update core.member set role='deactivated:owner' where organization_id=$1", [a.orgId]);
      await expect(addSharedCustomer(handle, a, { name: 'Late' })).rejects.toThrow('denied');
      expect(
        await a.query(
          "select count(*)::int n from core.customers where org_id=$1 and name in ('Intruder','Member','Late','Ok')",
          [a.orgId],
        ),
      ).toEqual([{ n: 0 }]);
      expect(await b.query('select count(*)::int n from core.customers where org_id=$1', [b.orgId])).toEqual([
        { n: 0 },
      ]);
    } finally {
      await Promise.all([a.destroy(), b.destroy()]);
    }
  },
);
