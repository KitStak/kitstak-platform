/**
 * A project links only a live customer of its own workspace, on create and on update (architecture
 * finding AF-33). The shared registry `core.customers` also holds archived customers and other
 * workspaces' rows, and some readers look a linked customer up by id alone.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';

const ready = await databaseReady(['pm.projects', 'core.customers']);

describe.skipIf(!ready)('project customer links', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let projectsDomain: typeof import('./projects');
  const customer: Record<'live' | 'archived' | 'otherOrg', string> = { live: '', archived: '', otherOrg: '' };

  const addCustomer = async (target: TestOrg, code: string, archived = false) =>
    (
      await target.query<{ id: string }>(
        `insert into core.customers (org_id, code, name, deleted_at) values ($1, $2, $3, ${archived ? 'now()' : 'null'}) returning id`,
        [target.orgId, code, `${code} Co`],
      )
    )[0]!.id;

  beforeAll(async () => {
    projectsDomain = await import('./projects');
    org = await createTestOrg('customer-link');
    other = await createTestOrg('customer-link-other');
    owner = await org.member('owner', 'Link Owner');
    customer.live = await addCustomer(org, 'LIVE1');
    customer.archived = await addCustomer(org, 'GONE1', true);
    customer.otherOrg = await addCustomer(other, 'OTHER1');
  });

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  it('links a live customer of the workspace', async () => {
    const project = await projectsDomain.createProject(owner, {
      name: 'Linked',
      key: 'LNK',
      crmCustomerId: customer.live,
    });
    expect(project.crmCustomerId).toBe(customer.live);
  });

  it('refuses an archived customer or another workspace customer on create', async () => {
    for (const id of [customer.archived, customer.otherOrg])
      await expect(
        projectsDomain.createProject(owner, { name: 'Bad link', key: 'BAD', crmCustomerId: id }),
      ).rejects.toThrow('That client is not in this workspace.');
  });

  it('refuses them on update too, and keeps the project as it was', async () => {
    const project = await projectsDomain.createProject(owner, { name: 'Edited', key: 'EDT' });
    for (const id of [customer.archived, customer.otherOrg])
      await expect(projectsDomain.updateProject(owner, project.id, { crmCustomerId: id })).rejects.toThrow(
        'That client is not in this workspace.',
      );
    const [row] = await org.query<{ crm_customer_id: string | null }>(
      'select crm_customer_id from pm.projects where id = $1',
      [project.id],
    );
    expect(row!.crm_customer_id).toBeNull();
  });

  it('refuses them as a new customer link, and links a live customer', async () => {
    const { addLink } = await import('./links');
    const project = await projectsDomain.createProject(owner, { name: 'Links', key: 'LNS' });
    for (const id of [customer.archived, customer.otherOrg, 'not-a-uuid'])
      await expect(
        addLink(owner, { projectId: project.id, targetType: 'core_customer', targetId: id }),
      ).rejects.toThrow('That client is not in this workspace.');
    await addLink(owner, { projectId: project.id, targetType: 'core_customer', targetId: customer.live });
    const [row] = await org.query<{ crm_customer_id: string | null }>(
      'select crm_customer_id from pm.projects where id = $1',
      [project.id],
    );
    expect(row!.crm_customer_id).toBe(customer.live);
  });

  it('still saves a project whose customer was archived after it was linked', async () => {
    const id = await addCustomer(org, 'LATER1');
    const project = await projectsDomain.createProject(owner, {
      name: 'Later',
      key: 'LTR',
      crmCustomerId: id,
    });
    await org.query('update core.customers set deleted_at = now() where id = $1', [id]);
    const saved = await projectsDomain.updateProject(owner, project.id, { name: 'Later renamed' });
    expect(saved).toMatchObject({ name: 'Later renamed', crmCustomerId: id });
  });
});
