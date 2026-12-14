import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';
it.skipIf(!(await databaseReady(['pm.attachments', 'core.catalog_bindings'])))(
  'keeps document codes behind project membership',
  async () => {
    const org = await createTestOrg('native-doc');
    try {
      const { createProject } = await import('./projects');
      const { linkDocument, listProjectAttachments } = await import('./attachments');
      const owner = await org.member('owner', 'Owner'),
        guest = await org.member('guest', 'Outside');
      const project = await createProject(owner, { key: 'DQA', name: 'Test files' });
      await org.query(
        "insert into core.catalog_entries(org_id,kind,code,name) values($1,'document','DOC','Test')",
        [org.orgId],
      );
      const id = crypto.randomUUID();
      await org.query(
        "insert into pm.attachments(id,org_id,project_id,name,content_type,size_bytes,storage,data) values($1,$2,$3,'Proof','text/plain',1,'db','x')",
        [id, org.orgId, project.id],
      );
      await expect(linkDocument(guest, id, 'DOC', null)).rejects.toThrow();
      await linkDocument(owner, id, 'DOC', null);
      await linkDocument(owner, id, 'DOC', null);
      await expect(linkDocument(owner, id, 'UNKNOWN', 'DOC')).rejects.toThrow(/check the document code/i);
      expect(
        await org.query(
          "select before,after from pm.activity where org_id=$1 and entity_id=$2 and verb='attachment.document_linked'",
          [org.orgId, id],
        ),
      ).toEqual([{ before: { documentCode: null }, after: { documentCode: 'DOC' } }]);
      expect((await listProjectAttachments(owner, project.id))[0]?.documentCode).toBe('DOC');
    } finally {
      await org.destroy();
    }
  },
);
